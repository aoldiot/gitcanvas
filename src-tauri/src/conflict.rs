use crate::{
    git, git_output,
    merge::{clean, commit::Action, verify, WRITES},
    run_blocking,
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Serialize, Debug)]
pub struct ConflictFile {
    pub path: String,
    pub ours: String,
    pub base: String,
    pub theirs: String,
    pub merged: String,
    pub ours_status: String,
    pub theirs_status: String,
}

#[derive(Deserialize)]
pub struct FileResolution {
    pub path: String,
    pub content: String,
}

#[derive(Deserialize)]
pub struct ConflictRequest {
    pub path: String,
    pub source: String,
    pub target: String,
    pub from: String,
    pub to: String,
    pub id: Option<String>,
    pub action: Option<Action>,
}

fn read_blob(p: &str, rev: &str, file: &str) -> String {
    if rev.is_empty() {
        return String::new();
    }
    git(p, &["show", &format!("{rev}:{file}")]).unwrap_or_default()
}

fn three_way_markers(p: &str, ours: &str, base: &str, theirs: &str) -> String {
    let dir = std::env::temp_dir().join(format!(
        "gc-merge-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    if fs::create_dir_all(&dir).is_err() {
        return ours.to_owned();
    }
    let f_ours = dir.join("ours");
    let f_base = dir.join("base");
    let f_theirs = dir.join("theirs");
    let _ = fs::write(&f_ours, ours);
    let _ = fs::write(&f_base, base);
    let _ = fs::write(&f_theirs, theirs);
    let out = git_output(
        p,
        &[
            "merge-file",
            "-p",
            "-L",
            "OURS",
            "-L",
            "BASE",
            "-L",
            "THEIRS",
            f_ours.to_str().unwrap_or(""),
            f_base.to_str().unwrap_or(""),
            f_theirs.to_str().unwrap_or(""),
        ],
    );
    let _ = fs::remove_dir_all(&dir);
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).into_owned(),
        Err(_) => ours.to_owned(),
    }
}

fn resolve_revs(r: &ConflictRequest) -> Result<(String, String, String, Vec<String>), String> {
    let p = &r.path;
    verify(p, &r.source, &r.from)?;
    verify(p, &r.target, &r.to)?;
    let (ours_rev, base_rev, theirs_rev) = match (r.id.as_deref(), r.action) {
        (Some(id), Some(Action::Pick)) => {
            let parent = git(p, &["show", "-s", "--format=%P", id, "--"])?
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_owned();
            (r.to.clone(), parent, id.to_owned())
        }
        (Some(id), Some(Action::Revert)) => {
            let parent = git(p, &["show", "-s", "--format=%P", id, "--"])?
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_owned();
            (r.to.clone(), id.to_owned(), parent)
        }
        _ => {
            let base = git(p, &["merge-base", &r.to, &r.from])
                .map(|s| s.trim().to_owned())
                .unwrap_or_default();
            (r.to.clone(), base, r.from.clone())
        }
    };

    // Find conflicted file paths using merge-tree (non-destructive, compatible with Git 2.39)
    let (mt_ours, mt_theirs) = if base_rev.is_empty() {
        (ours_rev.clone(), theirs_rev.clone())
    } else {
        let mk_virtual = |rev: &str| -> Result<String, String> {
            let tree = git(p, &["rev-parse", &format!("{rev}^{{tree}}")])?;
            Ok(git(
                p,
                &[
                    "-c",
                    "commit.gpgsign=false",
                    "-c",
                    "user.name=GitCanvas",
                    "-c",
                    "user.email=preview@localhost",
                    "commit-tree",
                    tree.trim(),
                    "-p",
                    &base_rev,
                    "-m",
                    "GitCanvas conflict preview",
                ],
            )?
            .trim()
            .to_owned())
        };
        (mk_virtual(&ours_rev)?, mk_virtual(&theirs_rev)?)
    };
    let out = git_output(
        p,
        &[
            "-c",
            "core.quotePath=false",
            "merge-tree",
            "--write-tree",
            "--name-only",
            &mt_ours,
            &mt_theirs,
        ],
    )?;
    let text = String::from_utf8_lossy(&out.stdout);
    let files: Vec<String> = text
        .lines()
        .skip(1)
        .take_while(|s| !s.is_empty())
        .map(|s| s.to_owned())
        .collect();
    Ok((ours_rev, base_rev, theirs_rev, files))
}

fn blob_status(base: &str, side: &str) -> String {
    if base.is_empty() && !side.is_empty() {
        "已新增".into()
    } else if !base.is_empty() && side.is_empty() {
        "已删除".into()
    } else {
        "已修改".into()
    }
}

pub(crate) fn inspect_conflicts(r: &ConflictRequest) -> Result<Vec<ConflictFile>, String> {
    let p = &r.path;
    let (ours_rev, base_rev, theirs_rev, files) = resolve_revs(r)?;
    let mut results = Vec::new();
    for file in files {
        let ours = read_blob(p, &ours_rev, &file);
        let base = read_blob(p, &base_rev, &file);
        let theirs = read_blob(p, &theirs_rev, &file);
        let merged = three_way_markers(p, &ours, &base, &theirs);
        let ours_status = blob_status(&base, &ours);
        let theirs_status = blob_status(&base, &theirs);
        results.push(ConflictFile {
            path: file,
            ours,
            base,
            theirs,
            merged,
            ours_status,
            theirs_status,
        });
    }
    Ok(results)
}

pub(crate) fn apply_resolutions(
    r: &ConflictRequest,
    resolutions: &[FileResolution],
) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let p = &r.path;
    verify(p, &r.source, &r.from)?;
    verify(p, &r.target, &r.to)?;
    let (current, _) = clean(p)?;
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

    let root = git(p, &["rev-parse", "--show-toplevel"])?;
    let root_path = Path::new(root.trim_end_matches(['\r', '\n']));

    let (abort_cmd, commit_msg) = match (r.id.as_deref(), r.action) {
        (Some(id), Some(Action::Pick)) => {
            let mut args = vec!["cherry-pick", "--no-commit"];
            if git(p, &["show", "-s", "--format=%P", id, "--"])?
                .split_whitespace()
                .count()
                > 1
            {
                args.extend(["-m", "1"]);
            }
            args.push(id);
            let _ = git_output(p, &args)?;
            let orig_msg = git(p, &["show", "-s", "--format=%B", id, "--"])
                .unwrap_or_else(|_| format!("Cherry-pick {id}"));
            ("cherry-pick", orig_msg.trim().to_owned())
        }
        (Some(id), Some(Action::Revert)) => {
            let mut args = vec!["revert", "--no-commit"];
            if git(p, &["show", "-s", "--format=%P", id, "--"])?
                .split_whitespace()
                .count()
                > 1
            {
                args.extend(["-m", "1"]);
            }
            args.push(id);
            let _ = git_output(p, &args)?;
            let title = git(p, &["show", "-s", "--format=%s", id, "--"])
                .unwrap_or_else(|_| id.to_owned());
            ("revert", format!("Revert \"{}\"", title.trim()))
        }
        _ => {
            let _ = git_output(
                p,
                &[
                    "merge",
                    "--no-ff",
                    "--no-commit",
                    "--no-autostash",
                    "--",
                    &r.from,
                ],
            )?;
            (
                "merge",
                format!("Merge branch '{}' into {}", r.source, r.target),
            )
        }
    };

    for res in resolutions {
        let target_file = root_path.join(&res.path);
        if let Some(parent) = target_file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Err(e) = fs::write(&target_file, &res.content) {
            let _ = git_output(p, &[abort_cmd, "--abort"]);
            return Err(format!("写入解决后的文件 {} 失败：{e}", res.path));
        }
        if let Err(e) = git(p, &["--literal-pathspecs", "add", "--", &res.path]) {
            let _ = git_output(p, &[abort_cmd, "--abort"]);
            return Err(format!("暂存 {} 失败：{e}", res.path));
        }
    }

    let remaining = git(p, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
    if !remaining.trim().is_empty() {
        let _ = git_output(p, &[abort_cmd, "--abort"]);
        return Err(format!(
            "仍有未解决的冲突文件：\n{}",
            remaining.trim()
        ));
    }

    if let Err(e) = git(p, &["commit", "-m", &commit_msg]) {
        let _ = git_output(p, &[abort_cmd, "--abort"]);
        return Err(format!("提交合并结果失败：{e}"));
    }

    Ok(())
}

#[tauri::command]
pub async fn conflict_files(request: ConflictRequest) -> Result<Vec<ConflictFile>, String> {
    run_blocking(move || inspect_conflicts(&request)).await
}

#[tauri::command]
pub async fn resolve_and_apply(
    request: ConflictRequest,
    resolutions: Vec<FileResolution>,
) -> Result<(), String> {
    run_blocking(move || apply_resolutions(&request, &resolutions)).await
}
