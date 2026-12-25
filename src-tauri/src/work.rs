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

#[derive(Serialize, Debug, Clone)]
pub struct StashFile {
    pub path: String,
    pub status: String,
    pub untracked: bool,
}

#[derive(Serialize, Debug, Clone)]
pub struct StashEntry {
    pub ref_name: String,
    pub oid: String,
    pub message: String,
    pub time: i64,
    pub files: Vec<StashFile>,
}

fn valid_stash_ref(r: &str) -> bool {
    r.strip_prefix("stash@{")
        .and_then(|s| s.strip_suffix('}'))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

fn stash_files_for(p: &str, stash_ref: &str) -> Result<Vec<StashFile>, String> {
    let mut files = Vec::new();
    let raw = git(
        p,
        &[
            "--no-optional-locks",
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            &format!("{stash_ref}^1"),
            stash_ref,
        ],
    )?;
    let mut parts = raw.split('\0').filter(|s| !s.is_empty());
    while let (Some(st), Some(fp)) = (parts.next(), parts.next()) {
        files.push(StashFile {
            path: fp.to_owned(),
            status: st.chars().next().unwrap_or('M').to_string(),
            untracked: false,
        });
    }
    let third = format!("{stash_ref}^3");
    if git(p, &["--no-optional-locks", "rev-parse", "--verify", "-q", &third]).is_ok() {
        let untracked_raw = git(
            p,
            &[
                "--no-optional-locks",
                "-c",
                "core.quotePath=false",
                "ls-tree",
                "-r",
                "--name-only",
                "-z",
                &third,
            ],
        )?;
        for fp in untracked_raw.split('\0').filter(|s| !s.is_empty()) {
            if !files.iter().any(|f| f.path == fp) {
                files.push(StashFile {
                    path: fp.to_owned(),
                    status: "?".into(),
                    untracked: true,
                });
            }
        }
    }
    Ok(files)
}

pub(crate) fn list_stashes(path: &str) -> Result<Vec<StashEntry>, String> {
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let p = root.trim_end_matches(['\r', '\n']);
    let raw = git(
        p,
        &["--no-optional-locks", "stash", "list", "--format=%gd%x00%H%x00%gs%x00%ct"],
    )?;
    let mut entries = Vec::new();
    for line in raw.lines().filter(|l| !l.is_empty()) {
        let mut cols = line.splitn(4, '\0');
        let (Some(ref_name), Some(oid), Some(message), Some(time_str)) =
            (cols.next(), cols.next(), cols.next(), cols.next())
        else {
            continue;
        };
        if !valid_stash_ref(ref_name) {
            continue;
        }
        let files = stash_files_for(p, ref_name).unwrap_or_default();
        entries.push(StashEntry {
            ref_name: ref_name.to_owned(),
            oid: oid.to_owned(),
            message: message.to_owned(),
            time: time_str.trim().parse().unwrap_or(0),
            files,
        });
    }
    Ok(entries)
}

pub(crate) fn restore_stash_files(
    path: &str,
    stash_ref: &str,
    selected: &[String],
    drop_after: bool,
) -> Result<String, String> {
    if !valid_stash_ref(stash_ref) {
        return Err("储藏引用无效。".into());
    }
    if selected.is_empty() {
        return Err("请至少选择一个要恢复的文件。".into());
    }
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let p = root.trim_end_matches(['\r', '\n']);
    let all_files = stash_files_for(p, stash_ref)?;
    let mut chosen = Vec::with_capacity(selected.len());
    for fp in selected {
        let Some(meta) = all_files.iter().find(|f| f.path == *fp) else {
            return Err(format!("储藏记录中未找到文件：{fp}"));
        };
        chosen.push(meta);
    }
    if drop_after && chosen.len() == all_files.len() {
        git(p, &["stash", "pop", stash_ref])?;
        return Ok(format!("已恢复全部 {} 个文件并移除储藏记录", chosen.len()));
    }
    for meta in &chosen {
        if meta.untracked {
            let spec = format!("{stash_ref}^3:{}", meta.path);
            let out = crate::git_output(p, &["show", &spec])?;
            if !out.status.success() {
                return Err(format!(
                    "恢复未跟踪文件 {} 失败：{}",
                    meta.path,
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
            let target = Path::new(p).join(&meta.path);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
            }
            fs::write(&target, &out.stdout)
                .map_err(|e| format!("写入文件 {} 失败：{e}", meta.path))?;
        } else if meta.status == "D" {
            let target = Path::new(p).join(&meta.path);
            if let Err(e) = fs::remove_file(&target) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!("删除文件 {} 失败：{e}", meta.path));
                }
            }
        } else {
            git(
                p,
                &[
                    "--literal-pathspecs",
                    "restore",
                    &format!("--source={stash_ref}"),
                    "--worktree",
                    "--",
                    &meta.path,
                ],
            )?;
        }
    }
    if drop_after {
        git(p, &["stash", "drop", stash_ref])?;
    }
    Ok(format!(
        "已恢复 {} 个文件到工作区{}",
        chosen.len(),
        if drop_after { "并移除储藏记录" } else { "" }
    ))
}

pub(crate) fn drop_stash_entry(path: &str, stash_ref: &str) -> Result<(), String> {
    if !valid_stash_ref(stash_ref) {
        return Err("储藏引用无效。".into());
    }
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let root = git(path, &["rev-parse", "--show-toplevel"])?;
    let p = root.trim_end_matches(['\r', '\n']);
    git(p, &["stash", "drop", stash_ref])?;
    Ok(())
}

#[tauri::command]
pub async fn stash_list(path: String) -> Result<Vec<StashEntry>, String> {
    run_blocking(move || list_stashes(&path)).await
}

#[tauri::command]
pub async fn stash_restore_files(
    path: String,
    stash_ref: String,
    files: Vec<String>,
    drop_after: bool,
) -> Result<String, String> {
    run_blocking(move || restore_stash_files(&path, &stash_ref, &files, drop_after)).await
}

#[tauri::command]
pub async fn stash_drop(path: String, stash_ref: String) -> Result<(), String> {
    run_blocking(move || drop_stash_entry(&path, &stash_ref)).await
}

#[tauri::command]
pub async fn quick_stash(path: String, message: String) -> Result<(), String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        let root = git(&path, &["rev-parse", "--show-toplevel"])?;
        let p = root.trim_end_matches(['\r', '\n']);
        if message.trim().is_empty() {
            git(p, &["stash", "push", "-u"])?;
        } else {
            git(p, &["stash", "push", "-u", "-m", message.trim()])?;
        }
        Ok(())
    })
    .await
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

    #[test]
    fn stash_list_and_selective_restore() {
        let root = crate::conflict::scratch().unwrap();
        let path = root.to_str().unwrap();
        git(path, &["init", "-q"]).unwrap();
        git(path, &["config", "user.name", "Tester"]).unwrap();
        git(path, &["config", "user.email", "t@example.com"]).unwrap();
        fs::write(root.join("a.txt"), "base-a\n").unwrap();
        fs::write(root.join("b.txt"), "base-b\n").unwrap();
        git(path, &["add", "."]).unwrap();
        git(path, &["commit", "-m", "init"]).unwrap();

        fs::write(root.join("a.txt"), "changed-a\n").unwrap();
        fs::write(root.join("b.txt"), "changed-b\n").unwrap();
        fs::write(root.join("new.txt"), "brand-new\n").unwrap();
        git(path, &["stash", "push", "-u", "-m", "my stash"]).unwrap();

        let entries = list_stashes(path).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].ref_name, "stash@{0}");
        let paths: Vec<&str> = entries[0].files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"a.txt"));
        assert!(paths.contains(&"b.txt"));
        assert!(paths.contains(&"new.txt"));

        // Restore only a.txt and new.txt, keep b.txt untouched and keep stash
        restore_stash_files(
            path,
            "stash@{0}",
            &["a.txt".into(), "new.txt".into()],
            false,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "changed-a\n");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "base-b\n");
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "brand-new\n");
        assert_eq!(list_stashes(path).unwrap().len(), 1);

        drop_stash_entry(path, "stash@{0}").unwrap();
        assert!(list_stashes(path).unwrap().is_empty());

        fs::remove_dir_all(root).unwrap();
    }
}

#[tauri::command]
pub async fn history_switch(
    path: String,
    expected: Index,
    branch: String,
    start: Option<String>,
) -> Result<(), String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        if inspect(&path)? != expected || !expected.files.is_empty() {
            return Err("请先处理工作区变更并刷新后再切换".into());
        }
        git(
            &path,
            &["check-ref-format", &format!("refs/heads/{branch}")],
        )?;
        if branch.starts_with('-') {
            return Err("无效分支名".into());
        }
        if let Some(oid) = start {
            if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("无效提交".into());
            }
            git(
                &path,
                &["switch", "--no-overwrite-ignore", "-c", &branch, &oid],
            )?;
        } else {
            git(
                &path,
                &[
                    "switch",
                    "--no-overwrite-ignore",
                    "--no-guess",
                    "--",
                    &branch,
                ],
            )?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn history_fingerprint(path: String, file: String) -> Result<String, String> {
    run_blocking(move || {
        let status = git(
            &path,
            &[
                "--literal-pathspecs",
                "status",
                "--porcelain=v1",
                "--no-renames",
                "-uall",
                "-z",
                "--",
                &file,
            ],
        )?;
        if !status
            .split_terminator('\0')
            .any(|s| s.get(3..) == Some(&file))
        {
            return Err("文件状态已变化".into());
        }
        fingerprint(&path, &file)
    })
    .await
}

fn submit_paths(
    p: &str,
    expected: &Index,
    files: &[(String, String)],
    message: Option<&str>,
) -> Result<(), String> {
    let _guard = WRITES.lock().map_err(|_| "操作队列异常")?;
    if files.is_empty() || inspect(p)? != *expected {
        return Err("分支、工作区或暂存区已变化，请重新选择文件".into());
    }
    let mut new_files = vec![];
    let mut paths = vec![];
    for (file, hash) in files {
        let status = expected
            .files
            .split_terminator('\0')
            .find(|s| s.get(3..) == Some(file.as_str()))
            .ok_or("无效文件")?;
        if status.starts_with("??") {
            new_files.push(file.as_str());
        } else if !status.starts_with(' ') && status.as_bytes()[1] != b' ' {
            return Err(format!("{file} 已部分暂存，请在工作区处理"));
        }
        if fingerprint(p, file)? != *hash {
            return Err(format!("{file} 内容已变化，请重新选择"));
        }
        paths.push(file.as_str());
    }
    let run = |mut args: Vec<&str>, names: &[&str]| {
        args.push("--");
        git(p, &[args.as_slice(), names].concat()).map(|_| ())
    };
    let Some(msg) = message else {
        return run(vec!["--literal-pathspecs", "add", "-A"], &paths);
    };
    if msg.trim().is_empty() {
        return Err("请输入提交信息".into());
    }
    // Make untracked paths visible to commit --only without staging their contents.
    if !new_files.is_empty() {
        run(vec!["--literal-pathspecs", "add", "-N"], &new_files)?;
    }
    let result = run(
        vec!["--literal-pathspecs", "commit", "--only", "-m", msg],
        &paths,
    );
    if result.is_err() && !new_files.is_empty() {
        run(
            vec!["--literal-pathspecs", "reset", "-q", "HEAD"],
            &new_files,
        )?;
    }
    result
}

#[tauri::command]
pub async fn commit_selected_files(
    path: String,
    expected: Index,
    files: Vec<(String, String)>,
    message: Option<String>,
) -> Result<(), String> {
    run_blocking(move || submit_paths(&path, &expected, &files, message.as_deref())).await
}

#[test]
fn history_commit_isolated_and_checked() {
    let root = crate::conflict::scratch().unwrap();
    let p = root.to_str().unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["config", "user.name", "Tester"],
        vec!["config", "user.email", "t@example.com"],
    ] {
        git(p, &args).unwrap();
    }
    let file = "a[1] 空格";
    for name in [file, "a1 空格"] {
        fs::write(root.join(name), "before").unwrap();
    }
    git(p, &["add", "."]).unwrap();
    git(p, &["commit", "-m", "init"]).unwrap();
    fs::write(root.join("a1 空格"), "staged").unwrap();
    git(p, &["add", "a1 空格"]).unwrap();
    fs::write(root.join(file), "after").unwrap();
    fs::write(root.join("new"), "new").unwrap();
    let snapshot = inspect(p).unwrap();
    let selected = [file, "new"].map(|f| (f.to_owned(), fingerprint(p, f).unwrap()));
    fs::write(root.join(file), "changed").unwrap();
    assert!(submit_paths(p, &snapshot, &selected, Some("stale")).is_err());
    fs::write(root.join(file), "after").unwrap();
    submit_paths(p, &snapshot, &selected, Some("only")).unwrap();
    assert_eq!(git(p, &["show", "HEAD:a1 空格"]).unwrap(), "before");
    assert_eq!(git(p, &["show", ":a1 空格"]).unwrap(), "staged");
    assert_eq!(git(p, &["show", "HEAD:new"]).unwrap(), "new");
    fs::write(root.join("a1 空格"), "partial").unwrap();
    let partial = [("a1 空格".into(), fingerprint(p, "a1 空格").unwrap())];
    assert!(submit_paths(p, &inspect(p).unwrap(), &partial, Some("partial")).is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_branch_save_and_compare() {
    use crate::editor::{read_head_file, write_repo_file};
    let root = crate::conflict::scratch().unwrap();
    let p = root.to_str().unwrap();
    git(p, &["init", "-q"]).unwrap();
    git(p, &["config", "user.name", "Tester"]).unwrap();
    git(p, &["config", "user.email", "t@example.com"]).unwrap();
    let file = "Demo.java";
    fs::write(root.join(file), "base\n").unwrap();
    git(p, &["add", "."]).unwrap();
    git(p, &["commit", "-m", "init"]).unwrap();
    let index = inspect(p).unwrap();
    let branch = index.branch.clone();
    let head = index.head.clone();
    tauri::async_runtime::block_on(async {
        history_switch(p.into(), index, "topic".into(), Some(head.clone()))
            .await
            .unwrap();
        let save = |branch: String| {
            write_repo_file(
                p.into(),
                file.into(),
                "after\n".into(),
                Some("base\n".into()),
                Some(branch),
                Some(head.clone()),
            )
        };
        assert!(save(branch.clone()).await.is_err());
        history_switch(p.into(), inspect(p).unwrap(), branch.clone(), None)
            .await
            .unwrap();
        fs::write(root.join(file), "external").unwrap();
        assert!(save(branch.clone()).await.is_err());
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), "external");
        fs::write(root.join(file), "base\n").unwrap();
        save(branch).await.unwrap();
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), "after\n");
        assert_eq!(
            read_head_file(p.into(), file.into(), Some(head))
                .await
                .unwrap(),
            "base\n"
        );
        assert!(
            history_switch(p.into(), inspect(p).unwrap(), "topic".into(), None)
                .await
                .is_err()
        );
    });
    fs::remove_dir_all(root).unwrap();
}
