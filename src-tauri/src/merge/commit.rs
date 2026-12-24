use super::*;

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Pick,
    Revert,
    Restore,
}

fn tree(p: &str, id: &str) -> Result<String, String> {
    Ok(git(p, &["rev-parse", &format!("{id}^{{tree}}")])?
        .trim()
        .into())
}

// Give both sides the exact same base for a three-way patch preview on Git 2.39.
// No refs, index or working files are changed by these temporary objects.
pub(crate) fn virtual_commit(p: &str, tree: &str, parent: Option<&str>) -> Result<String, String> {
    let mut args = vec![
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=GitCanvas",
        "-c",
        "user.email=preview@localhost",
        "commit-tree",
        tree,
        "-m",
        "GitCanvas preview",
    ];
    if let Some(id) = parent {
        args.extend(["-p", id])
    }
    Ok(git(p, &args)?.trim().into())
}

pub(super) fn prepare(r: &Request, id: &str, action: Action) -> Result<Plan, String> {
    let p = &r.path;
    let (current, head) = validate(r)?;
    if id.len() != r.from.len() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效的提交 ID".into());
    }
    git(p, &["merge-base", "--is-ancestor", id, &r.from])
        .map_err(|_| "提交不在源分支中，请刷新。")?;
    if action != Action::Pick {
        git(p, &["merge-base", "--is-ancestor", id, &r.to])
            .map_err(|_| "所选提交不在目标分支历史中。")?;
    }
    let kind = match action {
        Action::Pick => "pick",
        Action::Revert => "revert",
        Action::Restore => "restore",
    };
    let mut plan = Plan {
        current,
        head,
        count: 1,
        kind: kind.into(),
        files: String::new(),
        tree: String::new(),
    };
    if action == Action::Restore {
        plan.tree = tree(p, id)?;
        return changes(r, plan);
    }
    let parents = git(p, &["show", "-s", "--format=%P", id, "--"])?;
    let parent = match parents.split_whitespace().next() {
        Some(oid) => oid.to_owned(),
        None => {
            if git(p, &["rev-parse", "--is-shallow-repository"])?.trim() == "true" {
                return Err("浅克隆缺少父提交，请先补全历史。".into());
            }
            let empty = git(p, &["mktree"])?;
            virtual_commit(p, empty.trim(), None)?
        }
    };
    let (base, other) = if action == Action::Pick {
        (parent.as_str(), id)
    } else {
        (id, parent.as_str())
    };
    let ours = virtual_commit(p, &tree(p, &r.to)?, Some(base))?;
    let theirs = virtual_commit(p, &tree(p, other)?, Some(base))?;
    merge_trees(r, plan, &ours, &theirs)
}

pub(super) fn run_change(
    r: &Request,
    id: &str,
    action: Action,
    expected: &Plan,
) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let plan = prepare(r, id, action)?;
    if &plan != expected || !matches!(plan.kind.as_str(), "pick" | "revert" | "restore") {
        return Err("预览已变化或无法执行，请刷新后重试。".into());
    }
    let p = &r.path;
    checkout(r, &plan)?;
    if action == Action::Restore {
        // Fast-forward to a new child of the current tip, never reset or rewrite it.
        let msg = format!("Restore tracked files to {}", id);
        let new = git(
            p,
            &[
                "-c",
                "commit.gpgsign=false",
                "commit-tree",
                &plan.tree,
                "-p",
                &r.to,
                "-m",
                &msg,
            ],
        )?;
        git(
            p,
            &[
                "merge",
                "--ff-only",
                "--no-autostash",
                "--no-overwrite-ignore",
                "--no-squash",
                "--",
                new.trim(),
            ],
        )?;
    } else {
        let op = if action == Action::Pick {
            "cherry-pick"
        } else {
            "revert"
        };
        let mut args = vec![op, "--no-edit"];
        if git(p, &["show", "-s", "--format=%P", id, "--"])?
            .split_whitespace()
            .count()
            > 1
        {
            args.extend(["-m", "1"])
        }
        args.push(id);
        git(p, &args).map_err(|e| {
            format!("{e}\n请检查 git status；若 {op} 正在进行，可解决冲突或使用 git {op} --abort。")
        })?;
    }
    if tree(p, "HEAD")? != plan.tree
        || git(p, &["rev-parse", "HEAD^"])?.trim() != r.to
        || git(p, &["symbolic-ref", "HEAD"])?.trim() != format!("refs/heads/{}", r.target)
    {
        return Err("Git 已执行，但结果与预览不同，请检查目标分支。".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn preview_change(request: Request, id: String, action: Action) -> Result<Plan, String> {
    run_blocking(move || prepare(&request, &id, action)).await
}
#[tauri::command]
pub async fn apply_change(
    request: Request,
    id: String,
    action: Action,
    plan: Plan,
) -> Result<(), String> {
    run_blocking(move || run_change(&request, &id, action, &plan)).await
}

pub(crate) fn run_batch_pick(r: &Request, ids: &[String]) -> Result<usize, String> {
    if ids.is_empty() {
        return Err("请至少选择一个提交".into());
    }
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let p = &r.path;
    let (current, _) = validate(r)?;
    for id in ids {
        if id.len() != r.from.len() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("无效的提交 ID：{id}"));
        }
        git(p, &["merge-base", "--is-ancestor", id, &r.from])
            .map_err(|_| format!("提交 {} 不在源分支 {} 中，请刷新。", &id[..7.min(id.len())], r.source))?;
    }
    if current != r.target {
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
    for id in ids {
        let mut args = vec!["cherry-pick", "--no-edit"];
        if git(p, &["show", "-s", "--format=%P", id, "--"])?
            .split_whitespace()
            .count()
            > 1
        {
            args.extend(["-m", "1"]);
        }
        args.push(id);
        if let Err(e) = git(p, &args) {
            let _ = git_output(p, &["cherry-pick", "--abort"]);
            return Err(format!(
                "批量挑选在提交 {} 处遇到冲突或错误，已自动回退该步。\n可单独拖拽此提交并使用三栏冲突对比解决。\n{e}",
                &id[..7.min(id.len())]
            ));
        }
    }
    Ok(ids.len())
}

#[tauri::command]
pub async fn apply_batch_pick(request: Request, ids: Vec<String>) -> Result<usize, String> {
    run_blocking(move || run_batch_pick(&request, &ids)).await
}
