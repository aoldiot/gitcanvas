use serde::Serialize;
use std::{
    fs,
    path::{Component, Path, PathBuf},
    process::Command,
};

use crate::{git, run_blocking};

const MAX_EDIT_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryItem {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
}

fn normalize_rel_path(rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().replace('\\', "/");
    let mut out = PathBuf::new();
    for comp in Path::new(&trimmed).components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(seg) => {
                if seg == ".git" {
                    return Err("不允许操作 .git 内部目录".into());
                }
                out.push(seg);
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("非法文件路径：不允许访问仓库外部路径".into());
            }
        }
    }
    Ok(out)
}

fn safe_repo_path(repo: &str, rel_path: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = Path::new(repo)
        .canonicalize()
        .map_err(|e| format!("无法访问仓库目录：{e}"))?;
    let rel = normalize_rel_path(rel_path)?;
    let full = root.join(&rel);
    if full.exists() {
        let canon = full
            .canonicalize()
            .map_err(|e| format!("无法解析目标路径：{e}"))?;
        if !canon.starts_with(&root) {
            return Err("目标路径超出仓库根目录范围".into());
        }
        Ok((root, canon))
    } else {
        if let Some(parent) = full.parent() {
            if parent.exists() {
                let canon_parent = parent
                    .canonicalize()
                    .map_err(|e| format!("无法解析父目录：{e}"))?;
                if !canon_parent.starts_with(&root) {
                    return Err("目标路径超出仓库根目录范围".into());
                }
            }
        }
        Ok((root, full))
    }
}

fn rel_string(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .to_string_lossy()
        .replace('\\', "/")
}

#[tauri::command]
pub async fn list_dir(path: String, rel_path: String) -> Result<Vec<DirEntryItem>, String> {
    run_blocking(move || {
        let (root, dir) = safe_repo_path(&path, &rel_path)?;
        if !dir.is_dir() {
            return Err("目标不是文件夹".into());
        }
        let mut items = Vec::new();
        let entries = fs::read_dir(&dir).map_err(|e| format!("读取目录失败：{e}"))?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == ".git" || name == ".DS_Store" {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let full_path = entry.path();
            let rel = rel_string(&root, &full_path);
            items.push(DirEntryItem {
                name,
                path: rel,
                is_dir: meta.is_dir(),
                size: if meta.is_file() { meta.len() } else { 0 },
            });
        }
        items.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(items)
    })
    .await
}

#[tauri::command]
pub async fn read_repo_file(path: String, rel_path: String) -> Result<FileContent, String> {
    run_blocking(move || {
        let (_root, full) = safe_repo_path(&path, &rel_path)?;
        if !full.is_file() {
            return Err("文件不存在或不是普通文件".into());
        }
        let meta = fs::metadata(&full).map_err(|e| format!("读取文件信息失败：{e}"))?;
        let size = meta.len();
        if size > MAX_EDIT_FILE_BYTES {
            return Ok(FileContent {
                path: rel_path,
                content: String::new(),
                size,
                binary: false,
                too_large: true,
            });
        }
        let bytes = fs::read(&full).map_err(|e| format!("读取文件失败：{e}"))?;
        let sample_len = bytes.len().min(8192);
        if bytes[..sample_len].contains(&0) {
            return Ok(FileContent {
                path: rel_path,
                content: String::new(),
                size,
                binary: true,
                too_large: false,
            });
        }
        let content = String::from_utf8(bytes)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        Ok(FileContent {
            path: rel_path,
            content,
            size,
            binary: false,
            too_large: false,
        })
    })
    .await
}

#[tauri::command]
pub async fn read_head_file(
    path: String,
    rel_path: String,
    revision: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let rel = normalize_rel_path(&rel_path)?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            return Ok(String::new());
        }
        let rev = revision.as_deref().unwrap_or("HEAD");
        if rev != "HEAD"
            && (!(rev.len() == 40 || rev.len() == 64)
                || !rev.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("无效提交".into());
        }
        let spec = format!("{rev}:{rel_str}");
        if revision.is_some() {
            // A path may not exist in the parent (new file or rename).
            if git(
                &path,
                &["ls-tree", "-z", rev, "--", &format!(":(literal){rel_str}")],
            )?
            .is_empty()
            {
                return Ok(String::new());
            }
            let size = git(&path, &["cat-file", "-s", &spec])?;
            if size.trim().parse::<u64>().unwrap_or(u64::MAX) > MAX_EDIT_FILE_BYTES {
                return Err("对比版本过大，无法编辑".into());
            }
            let content = git(&path, &["cat-file", "blob", &spec])?;
            if content.contains('\0') {
                return Err("对比版本为二进制文件".into());
            }
            return Ok(content);
        }
        match git(&path, &["show", &spec]) {
            Ok(out) => Ok(out),
            Err(_) => Ok(String::new()),
        }
    })
    .await
}

#[tauri::command]
pub async fn write_repo_file(
    path: String,
    rel_path: String,
    content: String,
    expected: Option<String>,
    branch: Option<String>,
    head: Option<String>,
) -> Result<(), String> {
    run_blocking(move || {
        let _guard = crate::merge::WRITES.lock().map_err(|_| "操作队列异常")?;
        if let Some(branch) = branch {
            let (current, oid) = crate::merge::ready(&path)?;
            if current != branch || head.is_some_and(|v| v != oid) {
                return Err("分支或 HEAD 已变化，请重新打开编辑器".into());
            }
        }
        let (_root, full) = safe_repo_path(&path, &rel_path)?;
        if let Some(old) = expected {
            if full != _root.join(&rel_path)
                || fs::read(&full).ok().as_deref() != Some(old.as_bytes())
            {
                return Err("文件已在外部修改、删除或为链接，请重新读取后再保存".into());
            }
        }
        if full.is_dir() {
            return Err("目标路径是文件夹，无法写入".into());
        }
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
        }
        fs::write(&full, content.as_bytes()).map_err(|e| format!("保存文件失败：{e}"))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn create_repo_entry(
    path: String,
    rel_path: String,
    is_dir: bool,
) -> Result<(), String> {
    run_blocking(move || {
        let (root, full) = safe_repo_path(&path, &rel_path)?;
        if full == root {
            return Err("请填写有效的文件或文件夹名称".into());
        }
        if full.exists() {
            return Err("同名文件或文件夹已存在".into());
        }
        if is_dir {
            fs::create_dir_all(&full).map_err(|e| format!("创建文件夹失败：{e}"))?;
        } else {
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
            }
            fs::write(&full, b"").map_err(|e| format!("创建文件失败：{e}"))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn rename_repo_entry(
    path: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    run_blocking(move || {
        let (root, from) = safe_repo_path(&path, &old_path)?;
        let (_root2, to) = safe_repo_path(&path, &new_path)?;
        if from == root || to == root {
            return Err("不允许重命名仓库根目录".into());
        }
        if !from.exists() {
            return Err("源文件或文件夹不存在".into());
        }
        if to.exists() {
            return Err("目标名称已存在".into());
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败：{e}"))?;
        }
        fs::rename(&from, &to).map_err(|e| format!("重命名失败：{e}"))?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_repo_entry(path: String, rel_path: String) -> Result<(), String> {
    run_blocking(move || {
        let (root, target) = safe_repo_path(&path, &rel_path)?;
        if target == root {
            return Err("不允许删除仓库根目录".into());
        }
        if !target.exists() {
            return Err("目标不存在".into());
        }
        if target.is_dir() {
            fs::remove_dir_all(&target).map_err(|e| format!("删除文件夹失败：{e}"))?;
        } else {
            fs::remove_file(&target).map_err(|e| format!("删除文件失败：{e}"))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn search_repo_files(
    path: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let max_n = limit.unwrap_or(80).clamp(1, 300);
        let q = query.trim().to_lowercase();
        let out = git(&path, &["ls-files", "--cached", "--others", "--exclude-standard"])?;
        let mut results = Vec::new();
        for line in out.lines() {
            let p = line.trim();
            if p.is_empty() {
                continue;
            }
            if q.is_empty() || p.to_lowercase().contains(&q) {
                results.push(p.to_owned());
                if results.len() >= max_n {
                    break;
                }
            }
        }
        Ok(results)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub line: usize,
    pub oid: String,
    pub author: String,
    pub author_time: i64,
    pub summary: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditor {
    pub id: String,
    pub name: String,
}

fn parse_blame_porcelain(raw: &str) -> Vec<BlameLine> {
    let mut out = Vec::new();
    let mut commit_meta: std::collections::HashMap<String, (String, i64, String)> =
        std::collections::HashMap::new();
    let mut cur_oid = String::new();
    let mut cur_line: usize = 0;
    let mut cur_author = String::new();
    let mut cur_time: i64 = 0;
    let mut cur_summary = String::new();
    let mut in_block = false;

    for raw_line in raw.lines() {
        if let Some(_content) = raw_line.strip_prefix('\t') {
            if in_block && cur_line > 0 {
                let is_uncommitted = cur_oid.bytes().all(|b| b == b'0');
                if !cur_author.is_empty() {
                    commit_meta.insert(
                        cur_oid.clone(),
                        (cur_author.clone(), cur_time, cur_summary.clone()),
                    );
                }
                let (author, author_time, summary) = if is_uncommitted {
                    ("未提交".to_owned(), 0, "工作区未提交的更改".to_owned())
                } else if let Some(meta) = commit_meta.get(&cur_oid) {
                    meta.clone()
                } else {
                    (cur_author.clone(), cur_time, cur_summary.clone())
                };
                out.push(BlameLine {
                    line: cur_line,
                    oid: if is_uncommitted { String::new() } else { cur_oid.clone() },
                    author,
                    author_time,
                    summary,
                });
            }
            in_block = false;
            cur_author.clear();
            cur_summary.clear();
            cur_time = 0;
            continue;
        }

        if !in_block {
            let mut parts = raw_line.split_whitespace();
            if let (Some(oid), Some(_orig), Some(final_ln)) =
                (parts.next(), parts.next(), parts.next())
            {
                if matches!(oid.len(), 40 | 64) && oid.bytes().all(|b| b.is_ascii_hexdigit()) {
                    cur_oid = oid.to_owned();
                    cur_line = final_ln.parse().unwrap_or(0);
                    in_block = true;
                }
            }
            continue;
        }

        if let Some(v) = raw_line.strip_prefix("author ") {
            cur_author = v.trim().to_owned();
        } else if let Some(v) = raw_line.strip_prefix("author-time ") {
            cur_time = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = raw_line.strip_prefix("summary ") {
            cur_summary = v.trim().to_owned();
        }
    }
    out
}

#[tauri::command]
pub async fn git_blame_file(path: String, rel_path: String) -> Result<Vec<BlameLine>, String> {
    run_blocking(move || {
        let rel = normalize_rel_path(&rel_path)?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            return Ok(Vec::new());
        }
        match git(&path, &["blame", "--line-porcelain", "--", &rel_str]) {
            Ok(out) => Ok(parse_blame_porcelain(&out)),
            Err(_) => Ok(Vec::new()),
        }
    })
    .await
}

struct EditorSpec {
    id: &'static str,
    name: &'static str,
    cli: &'static str,
    macos_apps: &'static [&'static str],
    supports_goto: bool,
}

const EDITOR_SPECS: &[EditorSpec] = &[
    EditorSpec {
        id: "cursor",
        name: "Cursor",
        cli: "cursor",
        macos_apps: &["Cursor"],
        supports_goto: true,
    },
    EditorSpec {
        id: "vscode",
        name: "VS Code",
        cli: "code",
        macos_apps: &["Visual Studio Code"],
        supports_goto: true,
    },
    EditorSpec {
        id: "vscode-insiders",
        name: "VS Code Insiders",
        cli: "code-insiders",
        macos_apps: &["Visual Studio Code - Insiders"],
        supports_goto: true,
    },
    EditorSpec {
        id: "trae",
        name: "Trae",
        cli: "trae",
        macos_apps: &["Trae"],
        supports_goto: true,
    },
    EditorSpec {
        id: "windsurf",
        name: "Windsurf",
        cli: "windsurf",
        macos_apps: &["Windsurf"],
        supports_goto: true,
    },
    EditorSpec {
        id: "zed",
        name: "Zed",
        cli: "zed",
        macos_apps: &["Zed"],
        supports_goto: false,
    },
    EditorSpec {
        id: "idea",
        name: "IntelliJ IDEA",
        cli: "idea",
        macos_apps: &["IntelliJ IDEA", "IntelliJ IDEA CE", "IntelliJ IDEA Ultimate"],
        supports_goto: false,
    },
    EditorSpec {
        id: "webstorm",
        name: "WebStorm",
        cli: "webstorm",
        macos_apps: &["WebStorm"],
        supports_goto: false,
    },
    EditorSpec {
        id: "pycharm",
        name: "PyCharm",
        cli: "pycharm",
        macos_apps: &["PyCharm", "PyCharm CE"],
        supports_goto: false,
    },
    EditorSpec {
        id: "goland",
        name: "GoLand",
        cli: "goland",
        macos_apps: &["GoLand"],
        supports_goto: false,
    },
    EditorSpec {
        id: "rustrover",
        name: "RustRover",
        cli: "rustrover",
        macos_apps: &["RustRover"],
        supports_goto: false,
    },
    EditorSpec {
        id: "sublime",
        name: "Sublime Text",
        cli: "subl",
        macos_apps: &["Sublime Text"],
        supports_goto: false,
    },
    EditorSpec {
        id: "xcode",
        name: "Xcode",
        cli: "xed",
        macos_apps: &["Xcode"],
        supports_goto: false,
    },
];

fn cli_exists(bin: &str) -> bool {
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let full = dir.join(bin);
            if full.is_file() {
                return true;
            }
            #[cfg(target_os = "windows")]
            {
                if dir.join(format!("{bin}.exe")).is_file()
                    || dir.join(format!("{bin}.cmd")).is_file()
                {
                    return true;
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        for dir in ["/usr/local/bin", "/opt/homebrew/bin"] {
            if Path::new(dir).join(bin).is_file() {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "macos")]
fn find_macos_app(spec: &EditorSpec) -> Option<&'static str> {
    let home = std::env::var("HOME").ok();
    for app in spec.macos_apps {
        if Path::new(&format!("/Applications/{app}.app")).exists() {
            return Some(*app);
        }
        if let Some(ref h) = home {
            if Path::new(&format!("{h}/Applications/{app}.app")).exists() {
                return Some(*app);
            }
        }
    }
    None
}

fn spec_available(spec: &EditorSpec) -> bool {
    if cli_exists(spec.cli) {
        return true;
    }
    #[cfg(target_os = "macos")]
    if find_macos_app(spec).is_some() {
        return true;
    }
    false
}

#[tauri::command]
pub async fn detect_external_editors() -> Result<Vec<ExternalEditor>, String> {
    run_blocking(|| {
        let mut found = Vec::new();
        for spec in EDITOR_SPECS {
            if spec_available(spec) {
                found.push(ExternalEditor {
                    id: spec.id.to_owned(),
                    name: spec.name.to_owned(),
                });
            }
        }
        Ok(found)
    })
    .await
}

fn launch_spec(
    spec: &EditorSpec,
    path: &str,
    target_file: Option<&PathBuf>,
    line: Option<usize>,
) -> bool {
    let goto_arg = target_file.map(|f| match line {
        Some(l) if l > 0 => format!("{}:{}", f.to_string_lossy(), l),
        _ => f.to_string_lossy().into_owned(),
    });

    if cli_exists(spec.cli) {
        let mut cmd = Command::new(spec.cli);
        if spec.supports_goto {
            cmd.arg(path);
            if let Some(ref g) = goto_arg {
                cmd.arg("-g").arg(g);
            }
        } else if let Some(f) = target_file {
            cmd.arg(f);
        } else {
            cmd.arg(path);
        }
        if cmd.spawn().is_ok() {
            return true;
        }
    }

    #[cfg(target_os = "macos")]
    if let Some(app) = find_macos_app(spec) {
        let mut cmd = Command::new("open");
        cmd.arg("-a").arg(app).arg(path);
        if let Some(f) = target_file {
            cmd.arg(f);
        }
        if cmd.spawn().is_ok() {
            return true;
        }
    }

    false
}

#[tauri::command]
pub fn open_in_external_editor(
    path: String,
    rel_path: Option<String>,
    line: Option<usize>,
    editor_id: Option<String>,
) -> Result<String, String> {
    let target_file = match rel_path {
        Some(ref rel) if !rel.trim().is_empty() => {
            let (_root, full) = safe_repo_path(&path, rel)?;
            Some(full)
        }
        _ => None,
    };

    if let Some(ref id) = editor_id {
        if let Some(spec) = EDITOR_SPECS.iter().find(|s| s.id == id.as_str()) {
            if launch_spec(spec, &path, target_file.as_ref(), line) {
                return Ok(spec.name.to_owned());
            }
            return Err(format!("无法启动 {}", spec.name));
        }
    }

    for spec in EDITOR_SPECS {
        if launch_spec(spec, &path, target_file.as_ref(), line) {
            return Ok(spec.name.to_owned());
        }
    }

    Err("未检测到本地代码编辑器，请先安装常用 IDE 或编辑器。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gitcanvas_editor_{name}_{ts}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_traversal_and_git_paths() {
        let dir = temp_dir("sec");
        let repo = dir.to_string_lossy().into_owned();
        assert!(safe_repo_path(&repo, "../secret.txt").is_err());
        assert!(safe_repo_path(&repo, ".git/config").is_err());
        assert!(safe_repo_path(&repo, "/etc/passwd").is_err());
        assert!(safe_repo_path(&repo, "src/app.ts").is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_write_and_binary_detection() {
        let dir = temp_dir("rw");
        let repo = dir.to_string_lossy().into_owned();
        fs::write(dir.join("hello.ts"), "export const x = 1;\n").unwrap();
        fs::write(dir.join("bin.dat"), b"\x00\x01\x02binary").unwrap();

        let (_root, text_path) = safe_repo_path(&repo, "hello.ts").unwrap();
        let text_bytes = fs::read(&text_path).unwrap();
        assert!(!text_bytes.contains(&0));
        assert_eq!(String::from_utf8(text_bytes).unwrap(), "export const x = 1;\n");

        let (_root, bin_path) = safe_repo_path(&repo, "bin.dat").unwrap();
        let bin_bytes = fs::read(&bin_path).unwrap();
        assert!(bin_bytes.contains(&0));

        let (_root, nested_path) = safe_repo_path(&repo, "nested/new.ts").unwrap();
        fs::create_dir_all(nested_path.parent().unwrap()).unwrap();
        fs::write(&nested_path, "console.log(42);\n").unwrap();
        let read_back = fs::read_to_string(dir.join("nested/new.ts")).unwrap();
        assert_eq!(read_back, "console.log(42);\n");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_git_blame_porcelain() {
        let sample = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2
author aoldiot
author-mail <a@example.com>
author-time 1700000000
summary feat: init
filename README.md
\tline one
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2
\tline two
0000000000000000000000000000000000000000 3 3 1
author Not Committed Yet
author-time 1700000100
summary Version of README.md from the index
filename README.md
\tline three
";
        let rows = parse_blame_porcelain(sample);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].author, "aoldiot");
        assert_eq!(rows[0].summary, "feat: init");
        assert_eq!(rows[1].author, "aoldiot");
        assert_eq!(rows[1].line, 2);
        assert_eq!(rows[2].author, "未提交");
        assert!(rows[2].oid.is_empty());
    }
}
