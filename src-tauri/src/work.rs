use crate::{
    git,
    merge::{ready, WRITES},
    run_blocking,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Index {
    branch: String,
    head: String,
    tree: String,
    pub(crate) files: String,
    #[serde(default)]
    pub(crate) stashes: usize,
}

pub(crate) fn inspect(p: &str) -> Result<Index, String> {
    let (branch, head) = ready(p)?;
    let files = git(
        p,
        &[
            "status",
            "--porcelain=v1",
            "--no-renames",
            "--untracked-files=all",
            "-z",
        ],
    )?;
    if files.contains('\u{fffd}') {
        return Err("存在无法正确显示的文件名，已暂停文件操作。".into());
    }
    let tree = git(p, &["write-tree"])?.trim().into();
    let stashes = git(p, &["stash", "list"])
        .map(|s| s.lines().filter(|l| !l.is_empty()).count())
        .unwrap_or(0);
    Ok(Index {
        branch,
        head,
        tree,
        files,
        stashes,
    })
}

pub(crate) fn diff_file(
    path: &str,
    file: &str,
    staged: bool,
    untracked: bool,
) -> Result<String, String> {
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let p = root.trim_end_matches(['\r', '\n']);
    if untracked && !staged {
        let full = Path::new(p).join(file);
        let bytes = fs::read(&full).map_err(|e| format!("无法读取文件：{e}"))?;
        if bytes.iter().take(8000).any(|&b| b == 0) {
            return Ok("(二进制文件，无法预览文本差异)".into());
        }
        let max_len = bytes.len().min(65536);
        let text = String::from_utf8_lossy(&bytes[..max_len]);
        let mut out = format!("--- /dev/null\n+++ b/{file}\n");
        for line in text.lines() {
            out.push('+');
            out.push_str(line);
            out.push('\n');
        }
        if bytes.len() > max_len {
            out.push_str("\n... (文件较大，已截断预览)");
        }
        return Ok(out);
    }
    let mut args = vec!["-c", "core.quotePath=false", "diff", "--no-ext-diff"];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", file]);
    let diff = git(p, &args)?;
    if diff.is_empty() {
        Ok("(无文本差异)".into())
    } else {
        Ok(diff)
    }
}

#[tauri::command]
pub async fn work_status(path: String) -> Result<Index, String> {
    run_blocking(move || inspect(&path)).await
}

#[tauri::command]
pub async fn file_diff(
    path: String,
    file: String,
    staged: bool,
    untracked: bool,
) -> Result<String, String> {
    run_blocking(move || diff_file(&path, &file, staged, untracked)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Stage,
    Unstage,
    StageAll,
    UnstageAll,
    Discard,
    Commit,
    Stash,
    StashPop,
}
pub(crate) fn update(path: &str, expected: &Index, op: Op, value: &str) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let p = root.trim_end_matches(['\r', '\n']);
    let actual = inspect(p)?;
    if actual != *expected {
        return Err("分支、文件列表或暂存区已变化，请刷新后重试。".into());
    }
    match op {
        Op::Commit => {
            if value.trim().is_empty() {
                return Err("请填写提交信息。".into());
            }
            git(p, &["commit", "-m", value])?;
        }
        Op::StageAll => {
            git(p, &["add", "-A"])?;
        }
        Op::UnstageAll => {
            git(p, &["reset", "HEAD", "--"])?;
        }
        Op::Stash => {
            if value.trim().is_empty() {
                git(p, &["stash", "push", "-u"])?;
            } else {
                git(p, &["stash", "push", "-u", "-m", value.trim()])?;
            }
        }
        Op::StashPop => {
            git(p, &["stash", "pop"])?;
        }
        Op::Stage | Op::Unstage | Op::Discard => {
            let entry = actual
                .files
                .split_terminator('\0')
                .find(|s| s.get(3..) == Some(value))
                .ok_or("该文件未出现在变更列表中。")?;
            match op {
                Op::Stage => {
                    git(p, &["--literal-pathspecs", "add", "--", value])?;
                }
                Op::Unstage => {
                    git(
                        p,
                        &["--literal-pathspecs", "restore", "--staged", "--", value],
                    )?;
                }
                Op::Discard => {
                    if entry.starts_with("??") {
                        let target = Path::new(p).join(value);
                        if target.is_dir() {
                            fs::remove_dir_all(&target)
                                .map_err(|e| format!("无法删除目录：{e}"))?;
                        } else {
                            fs::remove_file(&target)
                                .map_err(|e| format!("无法删除文件：{e}"))?;
                        }
                    } else {
                        git(p, &["--literal-pathspecs", "checkout", "--", value])?;
                    }
                }
                _ => unreachable!(),
            }
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn edit_work(path: String, expected: Index, op: Op, value: String) -> Result<(), String> {
    run_blocking(move || update(&path, &expected, op, &value)).await
}
