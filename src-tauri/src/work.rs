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
            "--no-optional-locks",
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
    use sha2::{Digest, Sha256};
    let staged = git(
        p,
        &[
            "--no-optional-locks",
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--no-ext-diff",
            "-z",
        ],
    )?;
    // Bind writes to the exact staged blob IDs without creating Git objects.
    let tree = Sha256::digest(staged.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let stashes = git(p, &["stash", "list", "--format=%H"])?.lines().count();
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
        use std::io::Read;
        let mut bytes = Vec::with_capacity(65537);
        fs::File::open(&full)
            .and_then(|f| f.take(65537).read_to_end(&mut bytes))
            .map_err(|e| format!("无法读取文件：{e}"))?;
        if bytes.iter().take(8000).any(|&b| b == 0) {
            return Ok("(二进制文件，无法预览文本差异)".into());
        }
        let max_len = bytes.len().min(65536);
        let mut slice = &bytes[..max_len];
        if bytes.len() > max_len {
            if let Err(e) = std::str::from_utf8(slice) {
                if e.error_len().is_none() {
                    slice = &slice[..e.valid_up_to()];
                }
            }
        }
        let text = String::from_utf8_lossy(slice);
        let mut out = format!(
            "--- /dev/null\n+++ b/{file}\n@@ -0,0 +1,{} @@\n",
            text.lines().count()
        );
        for line in text.lines() {
            out.push('+');
            out.push_str(line);
            out.push('\n');
        }
        if !text.is_empty() && !text.ends_with('\n') && bytes.len() <= max_len {
            out.push_str("\\ No newline at end of file\n");
        }
        if bytes.len() > max_len {
            out.push_str("\n... (文件较大，已截断预览)");
        }
        return Ok(out);
    }
    let mut args = vec![
        "--no-optional-locks",
        "--literal-pathspecs",
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-ext-diff",
    ];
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

#[derive(Serialize)]
pub struct Preview {
    text: String,
    fingerprint: Option<String>,
}

pub(crate) fn fingerprint(p: &str, file: &str) -> Result<String, String> {
    let target = Path::new(p).join(file);
    match fs::symlink_metadata(target) {
        Ok(m) if m.is_file() => git(p, &["hash-object", "--no-filters", "--", file]),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("missing".into()),
        _ => Err("只能放弃普通文件的修改，请在 Git 中处理目录或链接。".into()),
    }
}

#[tauri::command]
pub async fn file_diff(
    path: String,
    file: String,
    staged: bool,
    untracked: bool,
) -> Result<Preview, String> {
    run_blocking(move || {
        let root = git(&path, &["rev-parse", "--show-toplevel"])?;
        let p = root.trim_end_matches(['\r', '\n']);
        let status = git(
            p,
            &[
                "--literal-pathspecs",
                "--no-optional-locks",
                "status",
                "--porcelain=v1",
                "--no-renames",
                "-uall",
                "-z",
                "--",
                &file,
            ],
        )?;
        let entry = status
            .split_terminator('\0')
            .find(|s| s.get(3..) == Some(&file) && s.starts_with("??") == untracked)
            .ok_or("文件状态已变化，请刷新")?;
        if (staged && (untracked || entry.starts_with(' ')))
            || (!staged && entry.as_bytes()[1] == b' ')
        {
            return Err("文件状态已变化，请刷新".into());
        }
        let before = fingerprint(p, &file).ok();
        if untracked && before.is_none() {
            return Err("不支持预览未跟踪目录或链接".into());
        }
        let text = diff_file(p, &file, staged, untracked)?;
        if before != fingerprint(p, &file).ok() {
            return Err("文件已变化，请刷新预览".into());
        }
        Ok(Preview {
            text,
            fingerprint: before,
        })
    })
    .await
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
#[cfg(test)]
pub(crate) fn update(path: &str, expected: &Index, op: Op, value: &str) -> Result<(), String> {
    update_checked(path, expected, op, value, None)
}
pub(crate) fn update_checked(
    path: &str,
    expected: &Index,
    op: Op,
    value: &str,
    token: Option<&str>,
) -> Result<(), String> {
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
                .find(|s| {
                    s.get(3..) == Some(value)
                        && match op {
                            Op::Unstage => !s.starts_with(' ') && !s.starts_with("??"),
                            _ => s.as_bytes()[1] != b' ',
                        }
                })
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
                    if token != Some(fingerprint(p, value)?.as_str()) {
                        return Err("文件内容已变化，请刷新并重新确认放弃。".into());
                    }
                    if entry.starts_with("??") {
                        fs::remove_file(Path::new(p).join(value))
                            .map_err(|e| format!("无法删除文件：{e}"))?;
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
pub async fn edit_work(
    path: String,
    expected: Index,
    op: Op,
    value: String,
    fingerprint: Option<String>,
) -> Result<(), String> {
    run_blocking(move || update_checked(&path, &expected, op, &value, fingerprint.as_deref())).await
}

// A single window follows the active worktree, including linked worktree indexes.
static WATCH: std::sync::Mutex<Option<notify::RecommendedWatcher>> = std::sync::Mutex::new(None);

#[tauri::command]
pub async fn watch_work(path: String, changes: tauri::ipc::Channel<()>) -> Result<(), String> {
    run_blocking(move || {
        let mut slot = WATCH.lock().map_err(|_| "无法启动目录监听")?;
        *slot = None;
        if path.is_empty() {
            return Ok(());
        }
        let mut last = None;
        *slot = Some(start_watch(&path, move || {
            // A burst is covered by the trailing status read in the UI.
            let now = std::time::Instant::now();
            if last.is_none_or(|previous| now.duration_since(previous).as_millis() >= 50) {
                last = Some(now);
                let _ = changes.send(());
            }
        })?);
        Ok(())
    })
    .await
}

fn start_watch(
    path: &str,
    mut changed: impl FnMut() + Send + 'static,
) -> Result<notify::RecommendedWatcher, String> {
    use notify::{RecursiveMode, Watcher};
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let dir = git(path, &["rev-parse", "--absolute-git-dir"])?;
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if !matches!(event, Ok(ref e) if e.kind.is_access()) {
            changed();
        }
    })
    .map_err(|e| e.to_string())?;
    let root = Path::new(root.trim_end_matches(['\r', '\n']));
    let dir = Path::new(dir.trim_end_matches(['\r', '\n']));
    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    if !dir.starts_with(root) {
        watcher
            .watch(dir, RecursiveMode::NonRecursive)
            .map_err(|e| e.to_string())?;
    }
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watch_external_edits_and_index() {
        let root = crate::conflict::scratch().unwrap();
        let path = root.to_str().unwrap();
        git(path, &["init", "-q"]).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let _watch = start_watch(path, move || {
            let _ = tx.send(());
        })
        .unwrap();
        let wait = || rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        fs::write(root.join("sample"), "one").unwrap();
        wait();
        git(path, &["add", "sample"]).unwrap();
        wait();
        fs::rename(root.join("sample"), root.join("next")).unwrap();
        wait();
        fs::remove_file(root.join("next")).unwrap();
        wait();
        drop(_watch);
        fs::remove_dir_all(root).unwrap();
    }
}
