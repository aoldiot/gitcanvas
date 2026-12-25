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
pub async fn read_head_file(path: String, rel_path: String) -> Result<String, String> {
    run_blocking(move || {
        let rel = normalize_rel_path(&rel_path)?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty() {
            return Ok(String::new());
        }
        let spec = format!("HEAD:{rel_str}");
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
) -> Result<(), String> {
    run_blocking(move || {
        let (_root, full) = safe_repo_path(&path, &rel_path)?;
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

#[tauri::command]
pub fn open_in_external_editor(
    path: String,
    rel_path: Option<String>,
    line: Option<usize>,
) -> Result<String, String> {
    let target_file = match rel_path {
        Some(ref rel) if !rel.trim().is_empty() => {
            let (_root, full) = safe_repo_path(&path, rel)?;
            Some(full)
        }
        _ => None,
    };

    let goto_arg = target_file.as_ref().map(|f| match line {
        Some(l) if l > 0 => format!("{}:{}", f.to_string_lossy(), l),
        _ => f.to_string_lossy().into_owned(),
    });

    let cli_candidates: &[(&str, &str)] = &[
        ("cursor", "Cursor"),
        ("code", "VS Code"),
        ("zed", "Zed"),
        ("idea", "IntelliJ IDEA"),
    ];

    for (bin, label) in cli_candidates {
        let mut cmd = Command::new(bin);
        if *bin == "code" || *bin == "cursor" {
            cmd.arg(&path);
            if let Some(ref g) = goto_arg {
                cmd.arg("-g").arg(g);
            }
        } else if let Some(ref f) = target_file {
            cmd.arg(f);
        } else {
            cmd.arg(&path);
        }
        if cmd.spawn().is_ok() {
            return Ok((*label).to_owned());
        }
    }

    #[cfg(target_os = "macos")]
    {
        let app_candidates = [
            ("Cursor", "Cursor"),
            ("Visual Studio Code", "VS Code"),
            ("Zed", "Zed"),
        ];
        for (app, label) in app_candidates {
            let app_path = format!("/Applications/{app}.app");
            if Path::new(&app_path).exists() {
                let mut cmd = Command::new("open");
                cmd.arg("-a").arg(app).arg(&path);
                if let Some(ref f) = target_file {
                    cmd.arg(f);
                }
                if cmd.spawn().is_ok() {
                    return Ok(label.to_owned());
                }
            }
        }
    }

    Err("未检测到本地代码编辑器（Cursor / VS Code / Zed / IDEA），请先安装或配置命令行工具。".into())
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
}
