use crate::{
    git, git_output,
    merge::{
        clean,
        commit::{virtual_commit, Action},
        verify, WRITES,
    },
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
    pub choose_side: bool,
    pub merged: String,
    pub ours_status: String,
    pub theirs_status: String,
}

#[derive(Deserialize, Clone)]
pub struct FileResolution {
    pub path: String,
    pub side: Option<String>,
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

type Stages = [Option<(String, String)>; 3];
pub(crate) type Conflicts = std::collections::BTreeMap<String, Stages>;

pub(crate) fn stages(bytes: &[u8], preview: bool) -> Result<Conflicts, String> {
    let mut files = Conflicts::new();
    let mut rows = bytes.split(|b| *b == 0);
    if preview {
        rows.next();
    }
    for row in rows.take_while(|s| !s.is_empty()) {
        let line = std::str::from_utf8(row).map_err(|_| "冲突路径不是 UTF-8")?;
        let (info, file) = line.split_once('\t').ok_or("冲突索引无效")?;
        if file
            .split('/')
            .any(|part| matches!(part, "" | "." | "..") || part.eq_ignore_ascii_case(".git"))
            || Path::new(file)
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err("不安全的冲突路径".into());
        }
        let parts: Vec<_> = info.split_whitespace().collect();
        let [mode, oid, num] = parts.as_slice() else {
            return Err("冲突记录无效".into());
        };
        if !matches!(*mode, "100644" | "100755") {
            return Err(format!("{file} 是链接或子模块，请在 Git 中处理"));
        }
        let idx = match *num {
            "1" => 0,
            "2" => 1,
            "3" => 2,
            _ => return Err("冲突阶段无效".into()),
        };
        files.entry(file.into()).or_default()[idx] = Some((mode.to_string(), oid.to_string()));
    }
    if files.is_empty() {
        return Err("没有可处理的冲突，请刷新。".into());
    }
    Ok(files)
}

fn validate(r: &ConflictRequest) -> Result<(), String> {
    let p = &r.path;
    verify(p, &r.source, &r.from)?;
    verify(p, &r.target, &r.to)?;
    match (r.id.as_deref(), r.action) {
        (None, None) => Ok(()),
        (Some(id), Some(Action::Pick | Action::Revert))
            if id.len() == r.from.len() && id.bytes().all(|c| c.is_ascii_hexdigit()) =>
        {
            git(p, &["merge-base", "--is-ancestor", id, &r.from])?;
            if r.action == Some(Action::Revert) {
                git(p, &["merge-base", "--is-ancestor", id, &r.to])?;
            }
            Ok(())
        }
        _ => Err("无效的冲突操作或提交".into()),
    }
}

fn preview(r: &ConflictRequest) -> Result<Conflicts, String> {
    validate(r)?;
    let p = &r.path;
    let (ours, theirs) = if let Some(id) = r.id.as_deref() {
        let parents = git(p, &["show", "-s", "--format=%P", id, "--"])?;
        let parent = match parents.split_whitespace().next() {
            Some(x) => x.to_owned(),
            None => {
                if git(p, &["rev-parse", "--is-shallow-repository"])?.trim() == "true" {
                    return Err("浅克隆缺少父提交".into());
                }
                virtual_commit(p, git(p, &["mktree"])?.trim(), None)?
            }
        };
        let (base, other) = if r.action == Some(Action::Pick) {
            (parent.as_str(), id)
        } else {
            (id, parent.as_str())
        };
        let virtual_side = |rev: &str| {
            virtual_commit(
                p,
                git(p, &["rev-parse", &format!("{rev}^{{tree}}")])?.trim(),
                Some(base),
            )
        };
        (virtual_side(&r.to)?, virtual_side(other)?)
    } else {
        (r.to.clone(), r.from.clone())
    };
    let out = git_output(p, &["merge-tree", "--write-tree", "-z", &ours, &theirs])?;
    if out.status.code() != Some(1) {
        return Err(format!(
            "未检测到预期冲突，请刷新。{}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    stages(&out.stdout, true)
}

fn blob(p: &str, stage: &Option<(String, String)>) -> Result<Vec<u8>, String> {
    let Some((_, oid)) = stage else {
        return Ok(vec![]);
    };
    let out = git_output(p, &["cat-file", "blob", oid])?;
    if !out.status.success() {
        return Err("读取冲突文件失败".into());
    }
    Ok(out.stdout)
}

fn contents(p: &str, file: &str, st: &Stages) -> Result<Option<[String; 3]>, String> {
    // Respect explicit Git binary attributes even for UTF-8-compatible bytes.
    let attrs = git(p, &["check-attr", "-z", "diff", "merge", "--", file])?;
    if attrs
        .split_terminator('\0')
        .skip(2)
        .step_by(3)
        .any(|v| matches!(v, "unset" | "binary"))
    {
        return Ok(None);
    }
    let mut text = [String::new(), String::new(), String::new()];
    for (i, entry) in st.iter().enumerate() {
        let bytes = blob(p, entry)?;
        if bytes.contains(&0) {
            return Ok(None);
        }
        let Ok(value) = String::from_utf8(bytes) else {
            return Ok(None);
        };
        text[i] = value;
    }
    Ok(Some(text))
}

pub(crate) fn scratch() -> Result<std::path::PathBuf, String> {
    let id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let seq = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = format!("gitcanvas-{}-{id}-{seq}", std::process::id());

    let mut bases = vec![std::env::temp_dir()];
    #[cfg(unix)]
    {
        let fallback = std::path::PathBuf::from("/tmp");
        if bases[0] != fallback {
            bases.push(fallback);
        }
    }

    let mut last_err = String::new();
    for base in bases {
        let _ = fs::create_dir_all(&base);
        let path = base.join(&name);
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(&path) {
            Ok(()) => return Ok(path),
            Err(e) => last_err = format!("创建临时目录失败（{}）：{e}", path.display()),
        }
    }
    Err(last_err)
}

fn markers(p: &str, base: &str, ours: &str, theirs: &str) -> Result<String, String> {
    let dir = scratch()?;
    let result = (|| {
        for (name, text) in [("ours", ours), ("base", base), ("theirs", theirs)] {
            fs::write(dir.join(name), text).map_err(|e| e.to_string())?;
        }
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
                &dir.join("ours").to_string_lossy(),
                &dir.join("base").to_string_lossy(),
                &dir.join("theirs").to_string_lossy(),
            ],
        )?;
        if !matches!(out.status.code(), Some(0..=127)) {
            return Err(format!(
                "文本合并失败：{}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        String::from_utf8(out.stdout).map_err(|_| "合并结果编码无效".into())
    })();
    if let Err(e) = fs::remove_dir_all(dir) {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(format!("清理临时目录失败：{e}"));
        }
    }
    result
}

pub(crate) fn inspect_conflicts(r: &ConflictRequest) -> Result<Vec<ConflictFile>, String> {
    describe(&r.path, &preview(r)?)
}

pub(crate) fn describe(p: &str, conflicts: &Conflicts) -> Result<Vec<ConflictFile>, String> {
    let mut files = vec![];
    for (path, st) in conflicts {
        let data = contents(p, path, st)?;
        let choose_side = data.is_none()
            || st[1].is_none()
            || st[2].is_none()
            || st[1].as_ref().map(|x| &x.0) != st[2].as_ref().map(|x| &x.0);
        let [base, ours, theirs] = data.unwrap_or_default();
        let merged = if choose_side {
            String::new()
        } else {
            markers(p, &base, &ours, &theirs)?
        };
        let label = |i: usize| {
            if st[i].is_none() {
                "已删除"
            } else if choose_side {
                "保留整份"
            } else if st[0].is_none() {
                "新增"
            } else {
                "修改"
            }
        };
        files.push(ConflictFile {
            path: path.clone(),
            base,
            ours,
            theirs,
            merged,
            choose_side,
            ours_status: label(1).into(),
            theirs_status: label(2).into(),
        });
    }
    Ok(files)
}

// Only the disposable detached worktree ever enters a conflicted state.
fn resolve_in(
    w: &str,
    dir: &Path,
    r: &ConflictRequest,
    files: &Conflicts,
    resolutions: &[FileResolution],
) -> Result<String, String> {
    let (mut args, msg) = if let Some(id) = r.id.as_deref() {
        let pick = r.action == Some(Action::Pick);
        let mut args = vec![if pick { "cherry-pick" } else { "revert" }, "--no-commit"];
        if git(w, &["show", "-s", "--format=%P", id, "--"])?
            .split_whitespace()
            .count()
            > 1
        {
            args.extend(["-m", "1"]);
        }
        args.push(id);
        let msg = if pick {
            git(w, &["show", "-s", "--format=%B", id, "--"])?
        } else {
            format!(
                "Revert \"{}\"",
                git(w, &["show", "-s", "--format=%s", id, "--"])?.trim()
            )
        };
        (args, msg)
    } else {
        (
            vec![
                "merge",
                "--no-ff",
                "--no-commit",
                "--no-squash",
                "--no-autostash",
                "--",
                r.from.as_str(),
            ],
            format!("Merge branch '{}' into {}", r.source, r.target),
        )
    };
    args.splice(0..0, ["-c", "rerere.enabled=false"]);
    let out = git_output(w, &args)?;
    if out.status.code() != Some(1) {
        return Err(format!(
            "Git 未进入预期冲突状态：{}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let index = git_output(w, &["ls-files", "-u", "-z"])?;
    if !index.status.success() || stages(&index.stdout, false)? != *files {
        return Err("实际冲突与预览不一致，请刷新".into());
    }
    if r.id.is_none() && git(w, &["rev-parse", "MERGE_HEAD"])?.trim() != r.from {
        return Err("合并来源已变化".into());
    }
    resolve_index(w, dir, files, resolutions)?;
    let tree = git(w, &["write-tree"])?;
    git(w, &["commit", "-m", msg.trim()])?;
    let parents = git(w, &["show", "-s", "--format=%P", "HEAD"])?;
    let expected = if r.id.is_some() {
        r.to.clone()
    } else {
        format!("{} {}", r.to, r.from)
    };
    if parents.trim() != expected || git(w, &["rev-parse", "HEAD^{tree}"])? != tree {
        return Err("提交结果与确认的内容不一致，未更新目标分支".into());
    }
    Ok(git(w, &["rev-parse", "HEAD"])?.trim().into())
}

pub(crate) fn resolve_index(
    w: &str,
    dir: &Path,
    files: &Conflicts,
    resolutions: &[FileResolution],
) -> Result<(), String> {
    let paths: std::collections::BTreeSet<_> = resolutions.iter().map(|v| &v.path).collect();
    if paths.len() != resolutions.len() || !paths.into_iter().eq(files.keys()) {
        return Err("冲突文件重复、缺失或不在清单中".into());
    }
    for res in resolutions {
        let st = &files[&res.path];
        let entry = match res.side.as_deref() {
            Some("ours") => st[1].clone(),
            Some("theirs") => st[2].clone(),
            None => {
                if st[1].is_none()
                    || st[2].is_none()
                    || st[1].as_ref().map(|x| &x.0) != st[2].as_ref().map(|x| &x.0)
                    || contents(w, &res.path, st)?.is_none()
                    || res.content.contains('\0')
                    || res.content.lines().any(|l| l.starts_with("<<<<<<<"))
                {
                    return Err("请完整选择一侧或解决剩余冲突".into());
                }
                // Never construct a filesystem write path from the renderer request.
                let tmp = dir.join("resolved");
                fs::write(&tmp, &res.content).map_err(|e| e.to_string())?;
                let oid = git(
                    w,
                    &[
                        "hash-object",
                        "-w",
                        "--no-filters",
                        "--",
                        &tmp.to_string_lossy(),
                    ],
                )?;
                Some((st[1].as_ref().unwrap().0.clone(), oid.trim().into()))
            }
            _ => return Err("无效的冲突选择".into()),
        };
        let f = res.path.as_str();
        if let Some((mode, id)) = entry {
            git(w, &["update-index", "--add", "--cacheinfo", &mode, &id, f])?;
            git(w, &["checkout-index", "--force", "--", f])?;
        } else {
            git(w, &["--literal-pathspecs", "rm", "-f", "--", f])?;
        }
    }
    Ok(())
}

pub(crate) fn apply_resolutions(
    r: &ConflictRequest,
    resolutions: &[FileResolution],
) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let p = &r.path;
    let initial = clean(p)?;
    let files = preview(r)?;
    let paths: std::collections::BTreeSet<_> = resolutions.iter().map(|v| &v.path).collect();
    if paths.len() != resolutions.len() || !paths.into_iter().eq(files.keys()) {
        return Err("冲突文件重复、缺失或不在清单中".into());
    }
    let dir = scratch()?;
    let work = dir.join("work");
    let w = work.to_str().ok_or("临时路径编码无效")?;
    if let Err(e) = git(
        p,
        &[
            "-c",
            "core.hooksPath=/dev/null",
            "worktree",
            "add",
            "--detach",
            w,
            &r.to,
        ],
    ) {
        let _ = fs::remove_dir(&dir);
        return Err(format!("创建临时工作树失败：{e}，请检查 {}", dir.display()));
    }
    let result = resolve_in(w, &dir, r, &files, resolutions);
    git(p, &["worktree", "remove", "--force", w])
        .map_err(|e| format!("临时工作树清理失败，请检查 {w}：{e}"))?;
    fs::remove_dir_all(&dir).map_err(|e| format!("临时目录清理失败：{e}"))?;
    let id = result.map_err(|e| format!("临时工作树已清理，未更新目标分支。{e}"))?;
    validate(r)?;
    if clean(p)? != initial {
        return Err("当前分支已变化，请刷新".into());
    }
    if initial.0 != r.target {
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
    if clean(p)? != (r.target.clone(), r.to.clone()) {
        return Err("目标分支已变化，请刷新".into());
    }
    git(
        p,
        &[
            "merge",
            "--ff-only",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-squash",
            "--",
            &id,
        ],
    )?;
    if clean(p)? != (r.target.clone(), id) {
        return Err("已执行更新，请检查目标分支和工作区状态。".into());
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
