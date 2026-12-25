#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod branches;
mod editor;
mod update;
mod conflict;
mod connections;
mod scan;
mod merge;
mod remote;
mod pull;
mod undo;
mod work;
use std::{
    io::{Read, Write},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

const GIT_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) fn git_output(path: &str, args: &[&str]) -> Result<Output, String> {
    git_output_with_timeout(path, args, GIT_TIMEOUT)
}

pub(crate) fn git_output_with_timeout(
    path: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<Output, String> {
    git_with_input(path, args, timeout, Stdio::null())
}

fn git_with_input(
    path: &str,
    args: &[&str],
    timeout: Duration,
    input: Stdio,
) -> Result<Output, String> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .stdin(input)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .spawn()
        .map_err(|e| format!("无法启动 Git，请检查安装。{e}"))?;
    let mut stdout = child.stdout.take().ok_or("无法读取 Git 输出")?;
    let mut stderr = child.stderr.take().ok_or("无法读取 Git 错误输出")?;
    let out_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_reader.join();
                    let _ = err_reader.join();
                    return Err(format!(
                        "Git 操作超时（超过 {} 秒，可能被网络、钩子、GPG 签名或凭证提示阻塞），已自动中止。",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 Git 进程失败：{e}"));
            }
        }
    };
    Ok(Output {
        status,
        stdout: out_reader.join().unwrap_or_default(),
        stderr: err_reader.join().unwrap_or_default(),
    })
}

pub(crate) fn git_with_stdin_bytes(
    path: &str,
    args: &[&str],
    timeout: Duration,
    bytes: &[u8],
) -> Result<Output, String> {
    let mut child = Command::new("git")
        .arg("-C")
        .arg(path)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .spawn()
        .map_err(|e| format!("无法启动 Git，请检查安装。{e}"))?;
    let mut stdin = child.stdin.take().ok_or("无法写入 Git 输入")?;
    let mut stdout = child.stdout.take().ok_or("无法读取 Git 输出")?;
    let mut stderr = child.stderr.take().ok_or("无法读取 Git 错误输出")?;
    let payload = bytes.to_vec();
    let in_writer = thread::spawn(move || {
        let _ = stdin.write_all(&payload);
    });
    let out_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err_reader = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = in_writer.join();
                    let _ = out_reader.join();
                    let _ = err_reader.join();
                    return Err(format!(
                        "Git 操作超时（超过 {} 秒，可能被网络、钩子、GPG 签名或凭证提示阻塞），已自动中止。",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 Git 进程失败：{e}"));
            }
        }
    };
    let _ = in_writer.join();
    Ok(Output {
        status,
        stdout: out_reader.join().unwrap_or_default(),
        stderr: err_reader.join().unwrap_or_default(),
    })
}

pub(crate) fn git_with_timeout(
    path: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    let output = git_output_with_timeout(path, args, timeout)?;
    if !output.status.success() {
        return Err(format!(
            "{}{}",
            String::from_utf8_lossy(&output.stderr),
            String::from_utf8_lossy(&output.stdout)
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn git(path: &str, args: &[&str]) -> Result<String, String> {
    git_with_timeout(path, args, GIT_TIMEOUT)
}

pub(crate) async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务执行失败：{e}"))?
}

#[tauri::command]
async fn branches(path: String) -> Result<String, String> {
    run_blocking(move || {
        git(&path,&["for-each-ref","--sort=-committerdate","--sort=-HEAD","--format=%(refname:lstrip=2)%00%(HEAD)%00%(objectname)%00%(subject)%00%(authorname)%00%(authordate:unix)%00%(parent)","refs/heads/"])
    })
    .await
}
#[tauri::command]
async fn history(
    path: String,
    oid: String,
    since: Option<i64>,
    until: Option<i64>,
    limit: Option<usize>,
) -> Result<String, String> {
    if !matches!(oid.len(), 40 | 64) || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("提交 ID 无效".into());
    }
    run_blocking(move || {
        let max_n = limit.unwrap_or(300).clamp(1, 2000);
        let limit_arg = format!("-{max_n}");
        let since_arg = since.filter(|v| *v > 0).map(|v| format!("--since={v}"));
        let until_arg = until.filter(|v| *v > 0).map(|v| format!("--until={v}"));
        let mut args: Vec<&str> = vec![
            "log",
            "--no-show-signature",
            "--topo-order",
            &limit_arg,
            "--format=%H%x00%s%x00%an%x00%at%x00%P",
        ];
        if let Some(ref s) = since_arg {
            args.push(s);
        }
        if let Some(ref u) = until_arg {
            args.push(u);
        }
        args.push(&oid);
        args.push("--");
        git(&path, &args)
    })
    .await
}

#[tauri::command]
async fn repo_authors(path: String) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let out = git(&path, &["shortlog", "-sn", "--all"])?;
        let mut seen = std::collections::HashSet::<String>::new();
        let mut authors = Vec::new();
        for line in out.lines() {
            let name = line
                .split_once('\t')
                .map(|(_, n)| n.trim())
                .unwrap_or("")
                .to_owned();
            if !name.is_empty() && seen.insert(name.clone()) {
                authors.push(name);
            }
        }
        Ok(authors)
    })
    .await
}
// Stream diffs directly between Git processes. Never buffer repository patches in the UI.
pub(crate) fn patch_map(
    path: &str,
    ids: &[String],
) -> Result<std::collections::HashMap<String, String>, String> {
    let mut map = std::collections::HashMap::new();
    if ids
        .iter()
        .any(|id| !matches!(id.len(), 40 | 64) || !id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("无效的提交 ID".into());
    }
    for chunk in ids.chunks(120) {
        let mut log = Command::new("git")
            .arg("-C")
            .arg(path)
            .args([
                "log",
                "--no-walk",
                "--no-merges",
                "--root",
                "--no-show-signature",
                "-p",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--full-index",
                "--format=commit %H",
            ])
            .args(chunk)
            .arg("--")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let pipe = log.stdout.take().ok_or("无法读取差异")?;
        let result = git_with_input(path, &["patch-id", "--verbatim"], GIT_TIMEOUT, pipe.into());
        if !matches!(&result, Ok(out) if out.status.success()) {
            let _ = log.kill();
        }
        let status = log.wait().map_err(|e| e.to_string())?;
        let out = result?;
        if !status.success() || !out.status.success() {
            return Err("无法计算补丁标识".into());
        }
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let (patch, oid) = line.split_once(' ').ok_or("补丁标识格式异常")?;
            if chunk.iter().any(|id| id == oid) {
                map.insert(oid.to_owned(), patch.to_owned());
            }
        }
    }
    Ok(map)
}

#[tauri::command]
async fn patch_ids(
    path: String,
    ids: Vec<String>,
) -> Result<std::collections::HashMap<String, String>, String> {
    run_blocking(move || patch_map(&path, &ids)).await
}

#[tauri::command]
fn open_in_file_manager(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if path.trim().is_empty() || !p.exists() {
        return Err("目录不存在".into());
    }
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(p).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("explorer").arg(p).status();
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let status = Command::new("xdg-open").arg(p).status();

    let status = status.map_err(|e| format!("无法打开目录：{e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("无法在文件管理器中打开目录".into())
    }
}

#[tauri::command]
fn open_project_home() -> Result<(), String> {
    let status = Command::new("open")
        .arg("https://github.com/aoldiot/gitcanvas")
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("无法打开 GitHub 仓库".into())
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            open_project_home,
            open_in_file_manager,
            branches,
            history,
            repo_authors,
            patch_ids,
            branches::compare_tips,
            branches::branch_diff,
            branches::content::branch_files,
            branches::content::branch_patch,
            branches::check_commits_applied,
            branches::history::commit_history,
            merge::preview_merge,
            merge::apply_merge,
            merge::repo_in_progress,
            merge::abort_operation,
            merge::commit::preview_change,
            merge::commit::apply_change,
            merge::commit::preview_batch_pick,
            merge::commit::apply_batch_pick,
            conflict::conflict_files,
            conflict::resolve_and_apply,
            branches::edit_branch,
            branches::branch_tracking,
            branches::unpushed_commits,
            remote::push_targets,
            remote::push_branch,
            remote::remote_info,
            remote::remote_action,
            update::update_branches,
            connections::probe_repository,
            connections::create_repository,
            scan::scan_repositories,
            scan::stop_scan,
            connections::clone_repository,
            connections::list_connections,
            connections::edit_connection,
            remote::remote_delta,
            pull::pull_options,
            pull::pull_branches,
            pull::pull_preview,
            pull::pull_continue,
            pull::pull_cancel,
            pull::pull_apply,
            pull::pull_restore,
            pull::pull_commits,
            remote::push_preview,
            remote::commit_list,
            remote::commit_files,
            remote::commit_file_diff,
            remote::filter_path_commits,
            undo::undo_state,
            undo::undo_commit,
            undo::redo_commit,
            work::work_status,
            work::watch_work,
            work::file_diff,
            work::edit_work,
            work::history_switch,
            work::history_fingerprint,
            work::commit_selected_files,
            work::stash_list,
            work::stash_restore_files,
            work::stash_drop,
            work::quick_stash,
            editor::list_dir,
            editor::read_repo_file,
            editor::read_head_file,
            editor::write_repo_file,
            editor::create_repo_entry,
            editor::rename_repo_entry,
            editor::delete_repo_entry,
            editor::search_repo_files,
            editor::git_blame_file,
            editor::detect_external_editors,
            editor::open_in_external_editor
        ])
        .run(tauri::generate_context!())
        .expect("GitCanvas failed to start")
}
