use crate::{
    git,
    merge::{clean, verify, WRITES},
    run_blocking,
};
use serde::{Deserialize, Serialize};
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BranchOp {
    Create,
    Switch,
    Rename,
    Delete,
    ForceDelete,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct BranchStatus {
    pub name: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct BranchDiff {
    pub base: String,
    pub target: String,
    pub ahead: usize,
    pub behind: usize,
    pub extra: String,
    pub missing: String,
}

fn check_branch_ref(p: &str, name: &str) -> Result<String, String> {
    if name.starts_with('-') || name == "HEAD" || name == "@" || name.is_empty() {
        return Err("分支名无效".into());
    }
    let reference = format!("refs/heads/{name}");
    git(p, &["check-ref-format", &reference])?;
    git(p, &["show-ref", "--verify", "--quiet", &reference])
        .map_err(|_| format!("分支 {name} 不存在"))?;
    Ok(reference)
}

fn ahead_behind(p: &str, base_ref: &str, target_ref: &str) -> Result<(usize, usize), String> {
    if base_ref == target_ref {
        return Ok((0, 0));
    }
    let range = format!("{base_ref}...{target_ref}");
    let out = git(
        p,
        &["rev-list", "--cherry-pick", "--left-right", "--count", &range],
    )?;
    let mut parts = out.split_whitespace();
    let behind = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or("无法解析落后提交数")?;
    let ahead = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or("无法解析领先提交数")?;
    Ok((ahead, behind))
}

pub(crate) fn compare_all(p: &str, base: &str) -> Result<Vec<BranchStatus>, String> {
    let base_ref = check_branch_ref(p, base)?;
    let list = git(
        p,
        &["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"],
    )?;
    let mut results = Vec::new();
    for name in list.lines().filter(|l| !l.is_empty()) {
        let target_ref = format!("refs/heads/{name}");
        let (ahead, behind) = ahead_behind(p, &base_ref, &target_ref)?;
        results.push(BranchStatus {
            name: name.to_owned(),
            ahead,
            behind,
        });
    }
    Ok(results)
}

pub(crate) fn diff_pair(p: &str, base: &str, target: &str) -> Result<BranchDiff, String> {
    let base_ref = check_branch_ref(p, base)?;
    let target_ref = check_branch_ref(p, target)?;
    let (ahead, behind) = ahead_behind(p, &base_ref, &target_ref)?;
    let range = format!("{base_ref}...{target_ref}");
    let extra = if ahead > 0 {
        git(
            p,
            &[
                "log",
                "--no-show-signature",
                "--cherry-pick",
                "--right-only",
                "--topo-order",
                "-40",
                "--format=%H%x00%s%x00%an%x00%at%x00%P",
                &range,
                "--",
            ],
        )?
    } else {
        String::new()
    };
    let missing = if behind > 0 {
        git(
            p,
            &[
                "log",
                "--no-show-signature",
                "--cherry-pick",
                "--left-only",
                "--topo-order",
                "-40",
                "--format=%H%x00%s%x00%an%x00%at%x00%P",
                &range,
                "--",
            ],
        )?
    } else {
        String::new()
    };
    Ok(BranchDiff {
        base: base.to_owned(),
        target: target.to_owned(),
        ahead,
        behind,
        extra,
        missing,
    })
}

#[tauri::command]
pub async fn compare_branches(path: String, base: String) -> Result<Vec<BranchStatus>, String> {
    run_blocking(move || compare_all(&path, &base)).await
}

#[tauri::command]
pub async fn branch_diff(
    path: String,
    base: String,
    target: String,
) -> Result<BranchDiff, String> {
    run_blocking(move || diff_pair(&path, &base, &target)).await
}

pub(crate) fn run(
    p: &str,
    op: BranchOp,
    name: &str,
    oid: &str,
    new: &str,
    base: &str,
) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    verify(p, name, oid)?;
    if matches!(op, BranchOp::Create | BranchOp::Rename) {
        if new.starts_with('-')
            || new == "@"
            || new == "HEAD"
            || new.is_empty()
            || new.trim() != new
            || git(p, &["check-ref-format", &format!("refs/heads/{new}")]).is_err()
        {
            return Err("分支名无效，请使用如 feat/login 的名称。".into());
        }
    }
    match op {
        BranchOp::Create => {
            if base.len() != oid.len()
                || !base.bytes().all(|b| b.is_ascii_hexdigit())
                || git(p, &["merge-base", "--is-ancestor", base, oid]).is_err()
            {
                return Err("起点已变化，请刷新。".into());
            }
            git(p, &["branch", "--no-track", "--", new, base])?;
        }
        BranchOp::Switch => {
            clean(p)?;
            git(
                p,
                &[
                    "checkout",
                    "--no-guess",
                    "--no-overwrite-ignore",
                    name,
                    "--",
                ],
            )?;
            if git(p, &["symbolic-ref", "HEAD"])?.trim() != format!("refs/heads/{name}") {
                return Err("切换结果与预期不符，请刷新".into());
            }
        }
        BranchOp::Rename => {
            clean(p)?;
            git(p, &["branch", "-m", "--", name, new])?;
        }
        BranchOp::Delete => {
            let (current, head) = clean(p)?;
            if current == name {
                return Err("无法删除当前分支，请先切换到其他分支。".into());
            }
            git(p, &["merge-base", "--is-ancestor", oid, &head])
                .map_err(|_| "此分支仍有未合入当前分支的提交，已阻止删除。如确认不再需要，可勾选「强制删除」后重试。")?;
            verify(p, name, oid)?;
            git(p, &["branch", "-d", "--", name])?;
        }
        BranchOp::ForceDelete => {
            let (current, _) = clean(p)?;
            if current == name {
                return Err("无法删除当前分支，请先切换到其他分支。".into());
            }
            verify(p, name, oid)?;
            git(p, &["branch", "-D", "--", name])?;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn edit_branch(
    path: String,
    op: BranchOp,
    name: String,
    oid: String,
    new: String,
    base: String,
) -> Result<(), String> {
    run_blocking(move || run(&path, op, &name, &oid, &new, &base)).await
}
