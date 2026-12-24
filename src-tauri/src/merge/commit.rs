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

#[derive(Serialize, Debug)]
pub struct BatchError {
    pub message: String,
    // Only set when the failed step left the target at the last verified commit.
    pub resume: Option<(usize, String)>,
}

impl From<String> for BatchError {
    fn from(message: String) -> Self {
        Self {
            message,
            resume: None,
        }
    }
}

impl From<&str> for BatchError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

pub(crate) fn run_batch_pick(r: &Request, ids: &[String]) -> Result<usize, BatchError> {
    if ids.is_empty() {
        return Err("请至少选择一个提交".into());
    }
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let p = &r.path;
    let (current, _) = validate(r)?;
    if r.source == r.target {
        return Err("来源和目标必须是不同分支".into());
    }
    let mut unique = std::collections::HashSet::new();
    let mut steps = Vec::new();
    for id in ids {
        if id.len() != r.from.len() || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("无效的提交 ID：{id}").into());
        }
        if !unique.insert(id.to_ascii_lowercase()) {
            return Err(format!("重复提交：{}", &id[..8]).into());
        }
        git(p, &["merge-base", "--is-ancestor", id, &r.from])
            .map_err(|_| format!("提交 {} 不在源分支 {} 中，请刷新。", &id[..8], r.source))?;
        let parents = git(p, &["show", "-s", "--format=%P", id, "--"])?;
        steps.push((id, parents.split_whitespace().count() > 1));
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
    let mut expected = (r.target.clone(), r.to.clone());
    for (done, (id, merge)) in steps.into_iter().enumerate() {
        let report = |reason: &str| {
            BatchError::from(format!(
            "目标 {} · 已成功 {done} 条，失败 {}，后续 {} 条未执行。\n已成功的提交保留，请勿重复挑选。\n{reason}",
            r.target, &id[..8], ids.len() - done - 1
        ))
        };
        if clean(p).as_ref() != Ok(&expected) {
            return Err(report("目标分支或工作区已变化，请检查 Git 状态。"));
        }
        let mut args = vec!["cherry-pick", "--no-edit"];
        if merge {
            args.extend(["-m", "1"]);
        }
        args.push(id);
        if let Err(e) = git(p, &args) {
            // Never abort an unrelated operation or reset earlier successful picks.
            let pending = git(p, &["rev-parse", "--verify", "CHERRY_PICK_HEAD"]);
            if pending.is_ok_and(|v| v.trim().eq_ignore_ascii_case(id))
                && git(p, &["rev-parse", "HEAD"]).is_ok_and(|v| v.trim() == expected.1)
                && git(p, &["symbolic-ref", "HEAD"])
                    .is_ok_and(|v| v.trim() == format!("refs/heads/{}", r.target))
            {
                if let Err(abort) = git(p, &["cherry-pick", "--abort"]) {
                    return Err(report(&format!(
                        "中止失败，请检查 git status。{abort}\n{e}"
                    )));
                }
            }
            let restored = clean(p).as_ref() == Ok(&expected);
            let state = if restored {
                "工作区已恢复至本步开始前。"
            } else {
                "工作区或分支状态未恢复，请先检查 git status。"
            };
            let mut error = report(&format!("{state}\n{e}"));
            if restored {
                error.resume = Some((done, expected.1));
            }
            return Err(error);
        }
        let next = git(p, &["rev-parse", "HEAD"]).map_err(|e| report(&e))?;
        if next.trim() == expected.1 {
            return Err(report("Git 未生成新提交，请核对目标分支。"));
        }
        expected.1 = next.trim().to_owned();
    }
    Ok(ids.len())
}

#[tauri::command]
pub async fn apply_batch_pick(request: Request, ids: Vec<String>) -> Result<usize, BatchError> {
    run_blocking(move || Ok(run_batch_pick(&request, &ids))).await?
}

#[derive(Serialize, Debug)]
pub(crate) struct PickCheck {
    pub ancestor: bool,
    pub equivalent: Option<String>,
    pub repeated: bool,
    pub unchecked: bool,
}

pub(crate) fn check_picks(r: &Request, ids: &[String]) -> Result<Vec<PickCheck>, String> {
    use std::collections::{HashMap, HashSet};
    let p = &r.path;
    verify(p, &r.source, &r.from)?;
    verify(p, &r.target, &r.to)?;
    let patches = crate::patch_map(p, ids)?;
    let mut seen = HashSet::new();
    let mut wanted = HashSet::new();
    let mut checks = Vec::new();
    for id in ids {
        let status = git_output(p, &["merge-base", "--is-ancestor", id, &r.to])?;
        let ancestor = match status.status.code() {
            Some(0) => true,
            Some(1) => false,
            _ => return Err("无法核对目标分支历史".into()),
        };
        let patch = patches.get(id);
        if let Some(key) = patch.filter(|_| !ancestor) {
            wanted.insert(key);
        }
        checks.push(PickCheck {
            ancestor,
            repeated: patch.is_some_and(|key| !seen.insert(key)),
            equivalent: None,
            unchecked: !ancestor && patch.is_none(),
        });
    }
    // Walk beyond the visible canvas. Stop as soon as every wanted patch is found.
    let mut found = HashMap::new();
    let mut incomplete = false;
    let started = std::time::Instant::now();
    let mut offset = 0;
    while !wanted.is_empty() {
        if started.elapsed().as_secs() >= 15 {
            incomplete = true;
            break;
        }
        let history = git(
            p,
            &[
                "rev-list",
                "--no-merges",
                "--max-count=120",
                &format!("--skip={offset}"),
                &r.to,
                "--",
            ],
        )?;
        let page: Vec<_> = history.lines().map(str::to_owned).collect();
        if page.is_empty() {
            break;
        }
        offset += page.len();
        let Ok(map) = crate::patch_map(p, &page) else {
            incomplete = true;
            break;
        };
        for oid in &page {
            if let Some(key) = map.get(oid) {
                if wanted.remove(key) {
                    found.insert(key.clone(), oid.clone());
                }
            }
        }
        if page.len() < 120 {
            break;
        }
    }
    for (id, check) in ids.iter().zip(&mut checks) {
        if !check.ancestor {
            check.equivalent = patches.get(id).and_then(|key| found.get(key)).cloned();
            check.unchecked |= incomplete && check.equivalent.is_none();
        }
    }
    Ok(checks)
}

#[tauri::command]
pub async fn preview_batch_pick(
    request: Request,
    ids: Vec<String>,
) -> Result<Vec<PickCheck>, String> {
    run_blocking(move || check_picks(&request, &ids)).await
}
