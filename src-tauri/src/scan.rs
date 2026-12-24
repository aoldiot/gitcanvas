use crate::{git, run_blocking};
use serde::Serialize;
use std::{
    fs,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

#[derive(Serialize, Default)]
pub struct Scan {
    repositories: Vec<Repository>,
    visited: usize,
    skipped: usize,
    stopped: bool,
}

#[derive(Serialize)]
struct Repository {
    path: String,
    issue: Option<&'static str>,
}

fn scan(root: &str, stop: &AtomicBool, progress: impl Fn(usize, usize)) -> Result<Scan, String> {
    let root = Path::new(root);
    if !root.is_absolute() || !root.is_dir() {
        return Err("请选择可访问的本地目录。".into());
    }
    let mut pending = vec![root.to_owned()];
    let mut result = Scan::default();
    let mut last = Instant::now();
    'walk: while let Some(dir) = pending.pop() {
        if stop.load(Ordering::Relaxed) {
            result.stopped = true;
            break;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if dir == root => return Err(format!("无法读取所选目录：{e}")),
            Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        result.visited += 1;
        if last.elapsed() >= Duration::from_millis(150) {
            progress(result.visited, result.repositories.len());
            last = Instant::now();
        }
        let mut marker = false;
        let mut head = false;
        let mut objects = false;
        let mut refs = false;
        let before = pending.len();
        for entry in entries {
            if stop.load(Ordering::Relaxed) {
                result.stopped = true;
                break 'walk;
            }
            let Ok((entry, kind)) = entry.and_then(|e| e.file_type().map(|kind| (e, kind))) else {
                result.skipped += 1;
                continue;
            };
            let name = entry.file_name();
            if name == ".git" {
                marker = kind.is_file() || kind.is_dir();
            } else if kind.is_dir() {
                objects |= name == "objects";
                refs |= name == "refs";
                pending.push(entry.path());
            } else if kind.is_file() && name == "HEAD" {
                head = true;
            }
        }
        let Some(path) = dir.to_str() else {
            result.skipped += 1;
            continue;
        };
        // Pin Git to the marker so a broken child cannot resolve to its parent repository.
        let issue = if marker {
            match git(path, &["--git-dir=.git", "for-each-ref", "--count=1", "refs/heads/"]) {
                Ok(out) if out.is_empty() => Some("暂无本地分支"),
                Ok(_) => None,
                Err(_) => {
                    result.skipped += 1;
                    continue;
                }
            }
        } else if head && objects && refs
            && git(path, &["--git-dir=.", "rev-parse", "--is-bare-repository"])
                .is_ok_and(|s| s.trim() == "true")
        {
            pending.truncate(before);
            Some("裸仓库，无工作区")
        } else {
            continue;
        };
        result.repositories.push(Repository { path: path.to_owned(), issue });
    }
    result.repositories.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(result)
}

// The desktop window keeps its single scan dialog open until the worker returns.
static STOP: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub async fn scan_repositories(root: String, progress: Channel<(usize, usize)>) -> Result<Scan, String> {
    STOP.store(false, Ordering::Relaxed);
    run_blocking(move || {
        scan(&root, &STOP, |dirs, found| {
            if progress.send((dirs, found)).is_err() {
                STOP.store(true, Ordering::Relaxed);
            }
        })
    }).await
}

#[tauri::command]
pub fn stop_scan() {
    STOP.store(true, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_nested_repos_worktrees_empty_and_bare_without_following_links() {
        let root = crate::conflict::scratch().unwrap();
        let path = root.to_str().unwrap();
        git(path, &["init", "-q", "-b", "main"]).unwrap();
        git(path, &["-c", "user.name=QA", "-c", "user.email=test@example.org",
            "commit", "--allow-empty", "-qm", "first"]).unwrap();
        git(path, &["worktree", "add", "-q", "--detach", "子 项目"]).unwrap();
        git(path, &["init", "-q", ".hidden/empty"]).unwrap();
        git(path, &["init", "-q", "--bare", "remote.git"]).unwrap();
        fs::create_dir_all(root.join("broken/.git")).unwrap();
        fs::create_dir_all(root.join(".git/ignore/.git")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("cycle")).unwrap();
        let run = |stop| scan(path, &AtomicBool::new(stop), |_, _| {}).unwrap();
        let result = run(false);
        assert_eq!(result.skipped, 1);
        assert_eq!(result.repositories.len(), 4);
        assert_eq!(result.repositories.iter().filter(|r| r.issue.is_none()).count(), 2);
        assert!(result.repositories.iter().any(|r| r.path == path));
        assert!(result.repositories.iter().any(|r| r.path.ends_with("子 项目")));
        assert!(run(true).stopped);
        fs::remove_dir_all(root).unwrap();
    }
}
