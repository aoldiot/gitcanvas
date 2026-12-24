use crate::{git, git_output, run_blocking};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::Mutex};

pub(crate) static WRITES: Mutex<()> = Mutex::new(());

#[derive(Deserialize, Clone)]
pub struct Request {
    path: String,
    source: String,
    target: String,
    from: String,
    to: String,
}
#[derive(Serialize, Deserialize, PartialEq, Debug)]
pub struct Plan {
    current: String,
    head: String,
    kind: String,
    count: usize,
    files: String,
    tree: String,
}

fn validate(r: &Request) -> Result<(String, String), String> {
    let p = &r.path;

    for (name, oid) in [(&r.source, &r.from), (&r.target, &r.to)] {
        verify(p, name, oid)?;
    }
    clean(p)
}
pub(crate) fn verify(p: &str, name: &str, oid: &str) -> Result<(), String> {
    let reference = format!("refs/heads/{name}");
    if name.starts_with('-') || name == "HEAD" || name == "@" {
        return Err("分支名无效".into());
    }
    git(p, &["check-ref-format", &reference])?;
    if git(p, &["show-ref", "--verify", "--hash", &reference])?.trim() != oid {
        return Err("分支已变化，请刷新后重新拖动。".into());
    }

    Ok(())
}
pub(crate) fn ready(p: &str) -> Result<(String, String), String> {
    let current =
        git(p, &["symbolic-ref", "-q", "HEAD"]).map_err(|_| "HEAD 已分离，请先切换到本地分支。")?;
    let current = current
        .trim()
        .strip_prefix("refs/heads/")
        .ok_or("当前不是本地分支")?
        .to_owned();
    let root = git(p, &["rev-parse", "--absolute-git-dir"])?;
    for state in [
        "MERGE_HEAD",
        "rebase-merge",
        "rebase-apply",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "sequencer",
        "BISECT_START",
        "index.lock",
    ] {
        if Path::new(root.trim_end()).join(state).exists() {
            return Err(format!("仓库正在进行其他操作（{state}），请先处理。"));
        }
    }
    Ok((current, git(p, &["rev-parse", "HEAD"])?.trim().into()))
}
pub(crate) fn in_progress_state(p: &str) -> Result<Option<String>, String> {
    let root = git(p, &["rev-parse", "--absolute-git-dir"])?;
    let dir = Path::new(root.trim_end());
    if dir.join("MERGE_HEAD").exists() {
        return Ok(Some("merge".into()));
    }
    if dir.join("rebase-merge").exists() || dir.join("rebase-apply").exists() {
        return Ok(Some("rebase".into()));
    }
    if dir.join("CHERRY_PICK_HEAD").exists() {
        return Ok(Some("cherry-pick".into()));
    }
    if dir.join("REVERT_HEAD").exists() {
        return Ok(Some("revert".into()));
    }
    Ok(None)
}

pub(crate) fn abort_in_progress(p: &str) -> Result<String, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    match in_progress_state(p)?.as_deref() {
        Some("merge") => {
            git(p, &["merge", "--abort"])?;
            Ok("已终止合并，工作区已恢复到合并前状态".into())
        }
        Some("rebase") => {
            git(p, &["rebase", "--abort"])?;
            Ok("已终止变基，分支已恢复到变基前状态".into())
        }
        Some("cherry-pick") => {
            git(p, &["cherry-pick", "--abort"])?;
            Ok("已终止挑选提交，工作区已恢复".into())
        }
        Some("revert") => {
            git(p, &["revert", "--abort"])?;
            Ok("已终止撤销提交，工作区已恢复".into())
        }
        _ => Err("当前没有正在进行的合并、变基或挑选操作。".into()),
    }
}

#[tauri::command]
pub async fn repo_in_progress(path: String) -> Result<Option<String>, String> {
    run_blocking(move || in_progress_state(&path)).await
}

#[tauri::command]
pub async fn abort_operation(path: String) -> Result<String, String> {
    run_blocking(move || abort_in_progress(&path)).await
}

pub(crate) fn clean(p: &str) -> Result<(String, String), String> {
    let state = ready(p)?;
    if !git(
        p,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )?
    .is_empty()
    {
        return Err(
            "工作区包含未提交或未跟踪的文件。请先在工作区提交，或使用 git stash -u 保存。".into(),
        );
    }
    Ok(state)
}

fn preview(r: &Request) -> Result<Plan, String> {
    if r.source == r.target {
        return Err("请选择两个不同的本地分支".into());
    }
    let (current, head) = validate(r)?;
    let p = &r.path;
    let count = git(
        p,
        &["rev-list", "--count", &format!("{}..{}", r.to, r.from)],
    )?
    .trim()
    .parse()
    .map_err(|_| "无法统计提交")?;
    let mut plan = Plan {
        current,
        head,
        count,
        kind: "same".into(),
        tree: String::new(),
        files: String::new(),
    };
    if count == 0 {
        return Ok(plan);
    }
    let base = git(p, &["merge-base", &r.to, &r.from])
        .map_err(|_| "无法找到共同祖先，暂不支持合并这两个分支。")?;
    if base.trim() == r.to {
        plan.kind = "ff".into();
        plan.tree = git(p, &["rev-parse", &format!("{}^{{tree}}", r.from)])?
            .trim()
            .into();
    } else {
        plan.kind = "merge".into();
        return merge_trees(r, plan, &r.to, &r.from);
    }
    changes(r, plan)
}

fn merge_trees(r: &Request, mut plan: Plan, ours: &str, theirs: &str) -> Result<Plan, String> {
    let p = &r.path;
    let out = git_output(
        p,
        &[
            "-c",
            "core.quotePath=false",
            "merge-tree",
            "--write-tree",
            "--name-only",
            ours,
            theirs,
        ],
    )?;
    let output = String::from_utf8_lossy(&out.stdout);
    match out.status.code() {
        Some(0) => {
            plan.tree = output.lines().next().ok_or("无法生成预览")?.into();
        }
        Some(1) => {
            plan.kind = "conflict".into();
            plan.files = output
                .lines()
                .skip(1)
                .take_while(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            return Ok(plan);
        }
        _ => {
            return Err(format!(
                "合并预览失败，请检查 Git 版本和仓库状态。\n{}",
                String::from_utf8_lossy(&out.stderr)
            ))
        }
    }

    changes(r, plan)
}
fn changes(r: &Request, mut plan: Plan) -> Result<Plan, String> {
    let p = &r.path;
    if plan.tree == git(p, &["rev-parse", &format!("{}^{{tree}}", r.to)])?.trim()
        && plan.kind != "merge"
        && plan.kind != "ff"
    {
        plan.kind = "same".into();
    }
    plan.files = git(
        p,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--no-ext-diff",
            "--name-status",
            &r.to,
            &plan.tree,
            "--",
        ],
    )?;
    Ok(plan)
}

fn execute(r: &Request, expected: &Plan) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "合并队列异常，请重启应用")?;
    let plan = preview(r)?;
    if &plan != expected {
        return Err("预览已失效，请刷新后重新拖动。".into());
    }
    let mode = match plan.kind.as_str() {
        "ff" => "--ff-only",
        "merge" => "--no-ff",
        _ => return Err("当前预览不可合并".into()),
    };
    let p = &r.path;
    checkout(r, &plan)?;
    let msg = format!("Merge branch '{}' into {}", r.source, r.target);
    git(
        p,
        &[
            "merge",
            mode,
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-squash",
            "--commit",
            "-m",
            &msg,
            "--",
            &r.from,
        ],
    )?;
    if git(p, &["symbolic-ref", "HEAD"])?.trim() != format!("refs/heads/{}", r.target)
        || git(p, &["rev-parse", "HEAD^{tree}"])?.trim() != plan.tree
        || git(p, &["merge-base", "--is-ancestor", &r.from, "HEAD"]).is_err()
    {
        return Err("Git 已执行，但结果与预览不同，请检查目标分支。".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn preview_merge(request: Request) -> Result<Plan, String> {
    run_blocking(move || preview(&request)).await
}
#[tauri::command]
pub async fn apply_merge(request: Request, plan: Plan) -> Result<(), String> {
    run_blocking(move || execute(&request, &plan)).await
}

#[cfg(test)]
mod tests;

fn checkout(r: &Request, plan: &Plan) -> Result<(), String> {
    let p = &r.path;
    if validate(r)? != (plan.current.clone(), plan.head.clone()) {
        return Err("当前分支已变化，请重新预览。".into());
    }
    if plan.current != r.target {
        git(
            p,
            &[
                "checkout",
                "--no-guess",
                "--no-overwrite-ignore",
                &r.target,
                "--",
            ],
        )?;
    }
    let (current, head) = validate(r)?;
    if current != r.target || head != r.to {
        return Err("目标分支已改变，停止合并。".into());
    }

    Ok(())
}
pub mod commit;
