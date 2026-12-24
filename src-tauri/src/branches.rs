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
    DeleteWithWorktree,
    ForceDeleteWithWorktree,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct BranchDiff {
    pub base: String,
    pub target: String,
    pub ahead: usize,
    pub behind: usize,
    pub extra: String,
    pub missing: String,
    pub files: usize,
    pub equivalent: Option<Vec<String>>,
    pub tips: [String; 2],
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
    let out = git(p, &["rev-list", "--left-right", "--count", &range])?;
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

pub(crate) fn compare_ids(p: &str, base: &str, target: &str) -> Result<(usize, usize), String> {
    for oid in [base, target] {
        if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("提交 ID 无效".into());
        }
    }
    ahead_behind(p, base, target)
}

pub(crate) fn diff_pair(p: &str, base: &str, target: &str) -> Result<BranchDiff, String> {
    let base_ref = check_branch_ref(p, base)?;
    let target_ref = check_branch_ref(p, target)?;
    // Resolve both names before reading counts, logs or trees.
    let base_ref = git(p, &["rev-parse", "--verify", &base_ref])?
        .trim()
        .to_owned();
    let target_ref = git(p, &["rev-parse", "--verify", &target_ref])?
        .trim()
        .to_owned();
    let (ahead, behind) = ahead_behind(p, &base_ref, &target_ref)?;
    let range = format!("{base_ref}...{target_ref}");
    let extra = if ahead > 0 {
        git(
            p,
            &[
                "log",
                "--no-show-signature",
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
    let files = git(
        p,
        &[
            "diff",
            "--no-ext-diff",
            "--name-only",
            "-z",
            &base_ref,
            &target_ref,
            "--",
        ],
    )?
    .bytes()
    .filter(|b| *b == 0)
    .count();
    let equivalent = if extra.is_empty() || missing.is_empty() {
        Some(vec![])
    } else {
        let ids = |raw: &str| {
            raw.lines()
                .map(|line| line.split('\0').next().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        let a = ids(&extra);
        let b = ids(&missing);
        let all = [a.clone(), b.clone()].concat();
        crate::patch_map(p, &all).ok().map(|map| {
            all.into_iter()
                .filter(|id| {
                    let other = if a.contains(id) { &b } else { &a };
                    map.get(id)
                        .is_some_and(|key| other.iter().any(|o| map.get(o) == Some(key)))
                })
                .collect()
        })
    };
    Ok(BranchDiff {
        files,
        equivalent,
        tips: [base_ref, target_ref],
        base: base.to_owned(),
        target: target.to_owned(),
        ahead,
        behind,
        extra,
        missing,
    })
}

#[tauri::command]
pub async fn compare_tips(
    path: String,
    base: String,
    target: String,
) -> Result<(usize, usize), String> {
    run_blocking(move || compare_ids(&path, &base, &target)).await
}

#[tauri::command]
pub async fn branch_diff(path: String, base: String, target: String) -> Result<BranchDiff, String> {
    run_blocking(move || diff_pair(&path, &base, &target)).await
}

fn find_linked_worktree(p: &str, name: &str) -> Result<Option<(String, bool)>, String> {
    let root = git(p, &["rev-parse", "--show-toplevel"])?;
    let root_path = std::path::Path::new(root.trim_end_matches(['\r', '\n']));
    let root_canon = std::fs::canonicalize(root_path).unwrap_or_else(|_| root_path.to_path_buf());

    let raw = git(p, &["worktree", "list", "--porcelain"])?;
    let target_ref = format!("refs/heads/{name}");
    let mut cur_path = String::new();
    let mut cur_branch = String::new();
    let mut cur_prunable = false;

    let check_entry = |wt: &str, br: &str, prunable: bool| -> Option<(String, bool)> {
        if wt.is_empty() || br != target_ref {
            return None;
        }
        let wt_p = std::path::Path::new(wt);
        let wt_canon = std::fs::canonicalize(wt_p).unwrap_or_else(|_| wt_p.to_path_buf());
        if wt_canon == root_canon {
            return None;
        }
        Some((wt.to_owned(), prunable || !wt_p.exists()))
    };

    for line in raw.lines() {
        if line.is_empty() {
            if let Some(found) = check_entry(&cur_path, &cur_branch, cur_prunable) {
                return Ok(Some(found));
            }
            cur_path.clear();
            cur_branch.clear();
            cur_prunable = false;
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            cur_path = rest.trim().to_owned();
        } else if let Some(rest) = line.strip_prefix("branch ") {
            cur_branch = rest.trim().to_owned();
        } else if line.starts_with("prunable") {
            cur_prunable = true;
        }
    }
    Ok(check_entry(&cur_path, &cur_branch, cur_prunable))
}

fn cleanup_stale_worktree_admin(p: &str, wt_path: &str, branch_name: &str) -> Result<bool, String> {
    let common = git(p, &["rev-parse", "--git-common-dir"])?;
    let common_raw = common.trim_end_matches(['\r', '\n']);
    let root = git(p, &["rev-parse", "--show-toplevel"])?;
    let root_path = std::path::Path::new(root.trim_end_matches(['\r', '\n']));
    let common_dir = if std::path::Path::new(common_raw).is_absolute() {
        std::path::PathBuf::from(common_raw)
    } else {
        root_path.join(common_raw)
    };
    let worktrees_dir = common_dir.join("worktrees");
    if !worktrees_dir.is_dir() {
        return Ok(false);
    }
    let target_ref = format!("ref: refs/heads/{branch_name}");
    let wt_norm = std::fs::canonicalize(wt_path).unwrap_or_else(|_| std::path::PathBuf::from(wt_path));
    let mut removed = false;
    if let Ok(entries) = std::fs::read_dir(&worktrees_dir) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let head_txt = std::fs::read_to_string(dir.join("HEAD")).unwrap_or_default();
            let gitdir_txt = std::fs::read_to_string(dir.join("gitdir")).unwrap_or_default();
            let gitdir_trimmed = gitdir_txt.trim();
            let entry_wt = std::path::Path::new(gitdir_trimmed)
                .parent()
                .map(|p| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()));
            let path_matches = entry_wt.as_ref().is_some_and(|p| *p == wt_norm)
                || gitdir_trimmed.starts_with(wt_path);
            if head_txt.trim() == target_ref && path_matches {
                std::fs::remove_dir_all(&dir)
                    .map_err(|e| format!("清理失效工作树元数据失败：{e}"))?;
                removed = true;
            }
        }
    }
    if removed {
        let _ = git(p, &["worktree", "prune"]);
    }
    Ok(removed)
}

fn remove_linked_worktree(
    p: &str,
    wt_path: &str,
    branch_name: &str,
    is_prunable: bool,
    force: bool,
) -> Result<(), String> {
    if is_prunable || !std::path::Path::new(wt_path).exists() {
        git(p, &["worktree", "prune"])?;
        if find_linked_worktree(p, branch_name)?.is_some() {
            cleanup_stale_worktree_admin(p, wt_path, branch_name)?;
        }
        return Ok(());
    }
    let res = if force {
        git(p, &["worktree", "remove", "--force", wt_path])
    } else {
        git(p, &["worktree", "remove", wt_path])
    };
    if let Err(e) = res {
        if e.contains("does not point back")
            || e.contains("validation failed")
            || e.contains("is not a working tree")
        {
            if cleanup_stale_worktree_admin(p, wt_path, branch_name)? {
                return Ok(());
            }
        }
        if !force && (e.contains("modified") || e.contains("untracked") || e.contains("--force")) {
            return Err(format!(
                "工作树 {wt_path} 内存在未提交或未跟踪文件，无法安全移除。如确认丢弃，请勾选「强制删除」后点击「移除 Worktree 并删除分支」。"
            ));
        }
        return Err(format!("移除工作树 {wt_path} 失败：{e}"));
    }
    Ok(())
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
        BranchOp::Delete | BranchOp::DeleteWithWorktree => {
            let remove_wt = matches!(op, BranchOp::DeleteWithWorktree);
            let (current, head) = clean(p)?;
            if current == name {
                return Err("无法删除当前分支，请先切换到其他分支。".into());
            }
            if let Some((wt_path, is_prunable)) = find_linked_worktree(p, name)? {
                if remove_wt {
                    remove_linked_worktree(p, &wt_path, name, is_prunable, false)?;
                } else if is_prunable {
                    return Err(format!(
                        "分支 {name} 关联的工作树（worktree）目录已失效：{wt_path}，无法直接删除。请点击「移除 Worktree 并删除分支」清理残留记录并删除该分支。"
                    ));
                } else {
                    return Err(format!(
                        "分支 {name} 正被其他工作树（worktree）检出占用：{wt_path}，Git 禁止直接删除。如确认不再需要该工作树，请点击「移除 Worktree 并删除分支」。"
                    ));
                }
            }
            let is_ancestor = git(p, &["merge-base", "--is-ancestor", oid, &head]).is_ok();
            let same_tree = !is_ancestor && git(p, &["diff", "--quiet", &head, oid]).is_ok();
            let cherry_out = if !is_ancestor && !same_tree {
                git(p, &["cherry", &head, oid]).ok()
            } else {
                None
            };
            let cherry_merged = cherry_out
                .as_deref()
                .is_some_and(|out| !out.lines().any(|l| l.starts_with('+')));
            if !is_ancestor && !same_tree && !cherry_merged {
                let unmerged = cherry_out
                    .as_deref()
                    .map(|out| out.lines().filter(|l| l.starts_with('+')).count())
                    .unwrap_or(0)
                    .max(1);
                return Err(format!(
                    "分支 {name} 上仍有 {unmerged} 个未合入当前分支 {current} 的提交（与工作区无关），已阻止删除。如确认不再需要，可勾选「强制删除」后重试。"
                ));
            }
            verify(p, name, oid)?;
            if is_ancestor {
                git(p, &["branch", "-d", "--", name])?;
            } else {
                git(p, &["branch", "-D", "--", name])?;
            }
        }
        BranchOp::ForceDelete | BranchOp::ForceDeleteWithWorktree => {
            let remove_wt = matches!(op, BranchOp::ForceDeleteWithWorktree);
            let (current, _) = clean(p)?;
            if current == name {
                return Err("无法删除当前分支，请先切换到其他分支。".into());
            }
            if let Some((wt_path, is_prunable)) = find_linked_worktree(p, name)? {
                if remove_wt {
                    remove_linked_worktree(p, &wt_path, name, is_prunable, true)?;
                } else if is_prunable {
                    return Err(format!(
                        "分支 {name} 关联的工作树（worktree）目录已失效：{wt_path}，无法直接删除。请点击「移除 Worktree 并删除分支」清理残留记录并删除该分支。"
                    ));
                } else {
                    return Err(format!(
                        "分支 {name} 正被其他工作树（worktree）检出占用：{wt_path}，Git 禁止直接删除（即使强制删除也需先移除占用工作树）。如确认不再需要该工作树，请点击「移除 Worktree 并删除分支」。"
                    ));
                }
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

#[derive(Serialize, Debug, PartialEq)]
pub struct BranchTrack {
    pub name: String,
    pub upstream: String,
    pub ahead: usize,
    pub behind: usize,
}

fn parse_track(track: &str) -> (usize, usize) {
    let mut ahead = 0usize;
    let mut behind = 0usize;
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    for part in inner.split(',') {
        let p = part.trim();
        if let Some(rest) = p.strip_prefix("ahead ") {
            ahead = rest.trim().parse().unwrap_or(0);
        } else if let Some(rest) = p.strip_prefix("behind ") {
            behind = rest.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

pub(crate) fn list_tracking(p: &str) -> Result<Vec<BranchTrack>, String> {
    let raw = git(
        p,
        &[
            "for-each-ref",
            "--format=%(refname:lstrip=2)%00%(upstream:short)%00%(upstream:track)",
            "refs/heads/",
        ],
    )?;
    let mut out = Vec::new();
    for line in raw.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.split('\0');
        let name = parts.next().unwrap_or("").to_owned();
        let upstream = parts.next().unwrap_or("").to_owned();
        let track = parts.next().unwrap_or("");
        let (ahead, behind) = parse_track(track);
        out.push(BranchTrack {
            name,
            upstream,
            ahead,
            behind,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn branch_tracking(path: String) -> Result<Vec<BranchTrack>, String> {
    run_blocking(move || list_tracking(&path)).await
}

pub(crate) fn list_unpushed(p: &str) -> Result<Vec<String>, String> {
    let raw = git(
        p,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--format=%(refname:lstrip=2)%00%(upstream:short)",
            "refs/heads/",
        ],
    )?;
    let mut oids = std::collections::HashSet::new();
    for line in raw.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.split('\0');
        let name = parts.next().unwrap_or("");
        let upstream = parts.next().unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let branch_ref = format!("refs/heads/{name}");
        let out = if !upstream.is_empty() {
            git(
                p,
                &[
                    "--no-optional-locks",
                    "rev-list",
                    "-n",
                    "120",
                    &format!("{upstream}..{branch_ref}"),
                ],
            )
            .ok()
        } else {
            git(
                p,
                &[
                    "--no-optional-locks",
                    "rev-list",
                    "-n",
                    "120",
                    &branch_ref,
                    "--not",
                    "--remotes",
                ],
            )
            .ok()
        };
        if let Some(list) = out {
            for oid in list.lines().filter(|s| !s.is_empty()) {
                oids.insert(oid.to_owned());
            }
        }
    }
    Ok(oids.into_iter().collect())
}

#[tauri::command]
pub async fn unpushed_commits(path: String) -> Result<Vec<String>, String> {
    run_blocking(move || list_unpushed(&path)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn delete_branch_detects_and_removes_linked_worktree() {
        let root = crate::conflict::scratch().unwrap();
        let repo = root.join("repo");
        let wt = root.join("wt-feature");
        fs::create_dir_all(&repo).unwrap();
        let p = repo.to_str().unwrap();
        git(p, &["init", "-q"]).unwrap();
        git(p, &["config", "user.name", "Tester"]).unwrap();
        git(p, &["config", "user.email", "t@example.com"]).unwrap();
        fs::write(repo.join("a.txt"), "hello\n").unwrap();
        git(p, &["add", "."]).unwrap();
        git(p, &["commit", "-m", "init"]).unwrap();
        git(p, &["branch", "feat-wt"]).unwrap();
        let oid = git(p, &["rev-parse", "refs/heads/feat-wt"]).unwrap().trim().to_owned();
        git(p, &["worktree", "add", wt.to_str().unwrap(), "feat-wt"]).unwrap();

        let err = run(p, BranchOp::Delete, "feat-wt", &oid, "", &oid).unwrap_err();
        assert!(err.contains("worktree"), "unexpected err: {err}");

        run(p, BranchOp::DeleteWithWorktree, "feat-wt", &oid, "", &oid).unwrap();
        assert!(!wt.exists());
        assert!(git(p, &["show-ref", "--verify", "--quiet", "refs/heads/feat-wt"]).is_err());

        // Broken worktree where directory no longer points back to .git/worktrees/*
        let wt2 = root.join("wt-broken");
        git(p, &["branch", "feat-broken"]).unwrap();
        let oid2 = git(p, &["rev-parse", "refs/heads/feat-broken"]).unwrap().trim().to_owned();
        git(p, &["worktree", "add", wt2.to_str().unwrap(), "feat-broken"]).unwrap();
        fs::remove_file(wt2.join(".git")).unwrap();
        fs::write(wt2.join(".git"), "gitdir: /tmp/unrelated\n").unwrap();

        run(p, BranchOp::DeleteWithWorktree, "feat-broken", &oid2, "", &oid2).unwrap();
        assert!(wt2.exists()); // unrelated directory must not be deleted
        assert!(git(p, &["show-ref", "--verify", "--quiet", "refs/heads/feat-broken"]).is_err());

        fs::remove_dir_all(root).unwrap();
    }
}
