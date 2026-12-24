use crate::{git, git_output, git_with_timeout, merge::WRITES, run_blocking};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    hash::{Hash, Hasher},
    path::Path,
    time::Duration,
};

fn validate_url(url: &str) -> Result<(), String> {
    if url.trim() != url
        || url.is_empty()
        || url.starts_with('-')
        || url.chars().any(char::is_control)
    {
        return Err("请输入有效的仓库地址。".into());
    }
    if Path::new(url).is_absolute() {
        return Ok(());
    }
    if let Some(path) = url.strip_prefix("file://") {
        if Path::new(path).is_absolute() {
            return Ok(());
        }
    }
    if url.contains(['?', '#']) {
        return Err("请去掉地址中的查询参数，使用 Git 凭据管理器登录。".into());
    }
    if let Some((scheme, rest)) = url.split_once("://") {
        if let Some((authority, path)) = rest.split_once('/') {
            let host = authority.rsplit('@').next().unwrap_or_default();
            if host.is_empty()
                || host.starts_with('-')
                || path.is_empty()
                || authority.chars().any(char::is_whitespace)
            {
                return Err("请检查仓库主机名和路径。".into());
            }
            match scheme {
                "https" | "http" if !authority.contains('@') => return Ok(()),
                "ssh"
                    if !authority
                        .split_once('@')
                        .is_some_and(|(user, _)| user.contains(':') || user.contains('@')) =>
                {
                    return Ok(())
                }
                "https" | "http" | "ssh" => {
                    return Err("地址不能包含登录凭据，请使用 Git 凭据管理器或 SSH 密钥。".into())
                }
                _ => {}
            }
        }
    } else if let Some((account, path)) = url.split_once(':') {
        if !path.is_empty()
            && !path.starts_with(':')
            && account.split_once('@').is_some_and(|(user, host)| {
                !user.is_empty()
                    && !host.is_empty()
                    && !host.starts_with('-')
                    && account
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "._-@".contains(c))
            })
        {
            return Ok(());
        }
    }
    Err("请使用 HTTPS、SSH、git@主机:路径 或本地绝对路径。".into())
}

fn check_branch(p: &str, branch: &str) -> Result<(), String> {
    if branch.starts_with('-') || branch == "HEAD" {
        return Err("分支名无效".into());
    }
    git(p, &["check-ref-format", &format!("refs/heads/{branch}")])
        .map(|_| ())
        .map_err(|_| "分支名无效".into())
}

fn probe(url: &str) -> Result<Vec<String>, String> {
    validate_url(url)?;
    let dir = std::env::temp_dir();
    let p = dir.to_str().ok_or("临时目录编码无效")?;
    let refs = git_with_timeout(
        p,
        &["ls-remote", "--heads", "--refs", "--", url],
        Duration::from_secs(60),
    )?;
    Ok(refs
        .lines()
        .filter_map(|l| {
            l.split_once("\trefs/heads/")
                .map(|(_, name)| name.to_owned())
        })
        .collect())
}

#[derive(Serialize, Debug)]
pub struct Cloned {
    path: String,
    opened: bool,
}

fn project_path(parent: &str, folder: &str) -> Result<String, String> {
    if folder.trim() != folder
        || folder.is_empty()
        || folder.contains(['/', '\\'])
        || matches!(folder, "." | "..")
        || folder.eq_ignore_ascii_case(".git")
        || folder.chars().any(char::is_control)
    {
        return Err("项目文件夹必须是单个目录名。".into());
    }
    if !Path::new(parent).is_absolute() || !Path::new(parent).is_dir() {
        return Err("请选择已有的本地目录。".into());
    }
    Path::new(parent)
        .join(folder)
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "目录编码无效".into())
}

fn reserve_project(dest: &str) -> Result<(), String> {
    // Reserve only a new child directory. Never delete a user's pre-existing files on failure.
    fs::create_dir(dest).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            "目标路径已存在，请更换文件夹名称。".to_string()
        } else {
            format!("无法创建项目目录：{e}")
        }
    })
}

#[derive(Deserialize)]
pub struct NewProject {
    parent: String,
    folder: String,
    branch: String,
    name: String,
    email: String,
}

fn create_project(project: NewProject) -> Result<String, String> {
    let NewProject { parent, folder, branch, name, email } = project;
    let path = project_path(&parent, &folder)?;
    check_branch(&parent, &branch)?;
    let mut args = Vec::new();
    let user = format!("user.name={name}");
    let mail = format!("user.email={email}");
    if !name.is_empty() || !email.is_empty() {
        if name.trim().is_empty() || email.trim().is_empty()
            || name.chars().chain(email.chars()).any(char::is_control)
        {
            return Err("请同时填写提交人姓名和邮箱。".into());
        }
        args.extend(["-c", &user, "-c", &mail]);
    }
    if name.is_empty() {
        // Check identity outside any enclosing repository before creating files.
        git(&std::env::temp_dir().to_string_lossy(), &["var", "GIT_AUTHOR_IDENT"])
            .map_err(|_| "未检测到 Git 身份，请填写提交人姓名和邮箱。")?;
    }
    reserve_project(&path)?;
    let mut initialize = || -> Result<(), String> {
        use std::io::Write;
        git(&path, &["init", "-q", "-b", &branch])?;
        let mut readme = fs::File::create_new(Path::new(&path).join("README.md"))
            .map_err(|e| e.to_string())?;
        writeln!(readme, "# {folder}").map_err(|e| e.to_string())?;
        git(&path, &["add", "-f", "--", "README.md"])?;
        args.extend(["commit", "-m", "初始化仓库", "--", "README.md"]);
        git(&path, &args)?;
        Ok(())
    };
    initialize().map_err(|e| format!("初始化未完成，已保留目录 {path}。\n{e}"))?;
    Ok(path)
}

#[tauri::command]
pub async fn create_repository(project: NewProject) -> Result<String, String> {
    run_blocking(move || create_project(project)).await
}

fn clone_into(url: &str, parent: &str, folder: &str, branch: &str) -> Result<Cloned, String> {
    validate_url(url)?;
    let path = project_path(parent, folder)?;
    let mut args = vec!["clone", "--no-local", "--no-recurse-submodules"];
    if !branch.is_empty() {
        check_branch(parent, branch)?;
        if !probe(url)?.iter().any(|b| b == branch) {
            return Err("远程没有这个分支，请重新检查地址。".into());
        }
        args.extend(["--branch", branch]);
    }
    reserve_project(&path)?;
    args.extend(["--", url, &path]);
    if let Err(e) = git_with_timeout(parent, &args, Duration::from_secs(1800)) {
        let _ = fs::remove_dir(&path);
        return Err(format!(
            "克隆失败，请检查地址、权限及目标目录 {path}。\n{e}"
        ));
    }
    let opened = !git(&path, &["for-each-ref", "--count=1", "refs/heads/"])?.is_empty();
    Ok(Cloned { path, opened })
}

#[derive(Serialize, Debug)]
pub struct Connection {
    name: String,
    url: String,
    push: String,
    separate_push: bool,
    version: String,
    multiple: bool,
}

fn configured(p: &str, name: &str, key: &str) -> Result<Vec<String>, String> {
    let out = git_output(
        p,
        &[
            "config",
            "--null",
            "--get-all",
            &format!("remote.{name}.{key}"),
        ],
    )?;
    if out.status.code() == Some(1) {
        return Ok(vec![]);
    }
    if !out.status.success() {
        return Err("读取远程配置失败".into());
    }
    Ok(String::from_utf8(out.stdout)
        .map_err(|_| "远程配置编码无效")?
        .split_terminator('\0')
        .map(str::to_owned)
        .collect())
}

fn connections(p: &str) -> Result<Vec<Connection>, String> {
    let mut result = vec![];
    for name in git(p, &["remote"])?.lines() {
        let urls = configured(p, name, "url")?;
        let pushes = configured(p, name, "pushurl")?;
        let mut digest = std::collections::hash_map::DefaultHasher::new();
        (name, &urls, &pushes, configured(p, name, "fetch")?).hash(&mut digest);
        let display = |v: &Vec<String>| {
            v.first()
                .filter(|url| validate_url(url).is_ok())
                .cloned()
                .unwrap_or_default()
        };
        result.push(Connection {
            name: name.to_owned(),
            url: display(&urls),
            push: display(&pushes),
            separate_push: !pushes.is_empty(),
            multiple: urls.len() > 1 || pushes.len() > 1,
            version: format!("{:x}", digest.finish()),
        });
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edit {
    Add,
    Rename,
    Url,
    Push,
    Remove,
}
#[derive(Deserialize)]
pub struct Change {
    op: Edit,
    name: String,
    value: String,
    version: String,
}

fn check_name(p: &str, name: &str) -> Result<(), String> {
    if name.starts_with('-') || name == "." || name.contains('/') || name.is_empty() {
        return Err("远程名称无效".into());
    }
    git(
        p,
        &["check-ref-format", &format!("refs/remotes/{name}/HEAD")],
    )
    .map(|_| ())
    .map_err(|_| "远程名称无效".into())
}

fn edit(p: &str, c: Change) -> Result<(), String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let old = connections(p)?;
    let name = c.name.as_str();
    let value = c.value.as_str();
    check_name(p, name)?;
    if !matches!(c.op, Edit::Add) {
        let entry = old
            .iter()
            .find(|v| v.name == name && v.version == c.version)
            .ok_or("远程配置已变化，请重新打开管理窗口。")?;
        if entry.multiple && matches!(c.op, Edit::Url | Edit::Push) {
            return Err("该远程有多个地址，请在 Git 中逐项管理。".into());
        }
    }
    let key = format!("remote.{name}.pushurl");
    let args = match c.op {
        Edit::Add => {
            validate_url(value)?;
            vec!["remote", "add", name, value]
        }
        Edit::Rename => {
            check_name(p, value)?;
            vec!["remote", "rename", name, value]
        }
        Edit::Url => {
            validate_url(value)?;
            vec!["remote", "set-url", name, value]
        }
        Edit::Push if value.is_empty() => vec!["config", "--local", "--unset-all", key.as_str()],
        Edit::Push => {
            validate_url(value)?;
            vec!["remote", "set-url", "--push", name, value]
        }
        Edit::Remove => vec!["remote", "remove", name],
    };
    git(p, &args).map(|_| ())
}

#[tauri::command]
pub async fn probe_repository(url: String) -> Result<Vec<String>, String> {
    run_blocking(move || probe(&url)).await
}
#[tauri::command]
pub async fn clone_repository(
    url: String,
    parent: String,
    folder: String,
    branch: String,
) -> Result<Cloned, String> {
    run_blocking(move || clone_into(&url, &parent, &folder, &branch)).await
}
#[tauri::command]
pub async fn list_connections(path: String) -> Result<Vec<Connection>, String> {
    run_blocking(move || connections(&path)).await
}
#[tauri::command]
pub async fn edit_connection(path: String, change: Change) -> Result<(), String> {
    run_blocking(move || edit(&path, change)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(String);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn setup() -> Temp {
        let root = Temp(
            crate::conflict::scratch()
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned(),
        );
        git(&root.0, &["init", "-q", "-b", "main"]).unwrap();
        git(
            &root.0,
            &[
                "-c",
                "user.name=QA",
                "-c",
                "user.email=test@example.org",
                "commit",
                "--allow-empty",
                "-qm",
                "First",
            ],
        )
        .unwrap();
        git(&root.0, &["branch", "feat/test"]).unwrap();
        root
    }

    #[test]
    fn create_and_open_project_without_overwriting_files() {
        let parent = setup();
        let create = |folder: &str, branch: &str| create_project(NewProject {
            parent: parent.0.clone(),
            folder: folder.into(),
            branch: branch.into(),
            name: "QA".into(),
            email: "qa@example.org".into(),
        });
        assert!(create("../escape", "main").is_err());
        assert!(create(".git", "main").is_err());
        assert!(create("demo", "bad branch").is_err());
        assert!(!Path::new(&parent.0).join("demo").exists());
        let path = create("示例 项目", "dev").unwrap();
        assert_eq!(git(&path, &["branch", "--show-current"]).unwrap().trim(), "dev");
        assert_eq!(git(&path, &["show", "HEAD:README.md"]).unwrap(), "# 示例 项目\n");
        assert!(git(&path, &["status", "--porcelain"]).unwrap().is_empty());
        let file = Path::new(&path).join("README.md");
        fs::write(&file, "keep").unwrap();
        assert!(create("示例 项目", "main").is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "keep");
    }

    #[test]
    fn clone_branch_and_protect_existing_paths() {
        let repo = setup();
        let parent = Temp(
            crate::conflict::scratch()
                .unwrap()
                .to_str()
                .unwrap()
                .to_owned(),
        );
        assert!(probe(&repo.0).unwrap().contains(&"feat/test".to_owned()));
        let cloned = clone_into(&repo.0, &parent.0, "有 空格", "feat/test").unwrap();
        assert!(cloned.opened);
        assert_eq!(
            git(&cloned.path, &["branch", "--show-current"])
                .unwrap()
                .trim(),
            "feat/test"
        );
        assert!(clone_into(&repo.0, &parent.0, "有 空格", "").is_err());
        assert!(clone_into(&repo.0, &parent.0, "../parent", "").is_err());
        assert!(clone_into(&repo.0, &parent.0, "missing", "deleted").is_err());
        assert!(
            clone_into(&repo.0, &parent.0, "default", "")
                .unwrap()
                .opened
        );
    }

    #[test]
    fn config_lifecycle_and_stale_edit() {
        let repo = setup();
        let p = &repo.0;
        let apply = |op, name: &str, value: &str, version: &str| {
            edit(
                p,
                Change {
                    op,
                    name: name.into(),
                    value: value.into(),
                    version: version.into(),
                },
            )
        };
        let current = || connections(p).unwrap().remove(0);
        apply(Edit::Add, "origin", p, "").unwrap();
        let initial = current();
        apply(
            Edit::Url,
            "origin",
            "https://example.org/project.git",
            &initial.version,
        )
        .unwrap();
        assert!(apply(Edit::Remove, "origin", "", &initial.version).is_err());
        apply(
            Edit::Push,
            "origin",
            "git@host:project.git",
            &current().version,
        )
        .unwrap();
        assert_eq!(current().push, "git@host:project.git");
        apply(Edit::Push, "origin", "", &current().version).unwrap();
        assert_eq!(current().push, "");
        apply(Edit::Rename, "origin", "mirror", &current().version).unwrap();
        assert_eq!(current().name, "mirror");
        apply(Edit::Remove, "mirror", "", &current().version).unwrap();
        assert!(connections(p).unwrap().is_empty());
    }

    #[test]
    fn hidden_addresses_are_not_returned_or_confused_with_defaults() {
        let repo = setup();
        git(
            &repo.0,
            &[
                "remote",
                "add",
                "origin",
                "https://hidden@example.invalid/repo",
            ],
        )
        .unwrap();
        git(
            &repo.0,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                "https://hidden@example.invalid/target",
            ],
        )
        .unwrap();
        let entry = connections(&repo.0).unwrap().remove(0);
        assert!(entry.url.is_empty() && entry.push.is_empty() && entry.separate_push);
        git(
            &repo.0,
            &[
                "remote",
                "set-url",
                "--add",
                "origin",
                "https://example.invalid/second",
            ],
        )
        .unwrap();
        let entry = connections(&repo.0).unwrap().remove(0);
        assert!(entry.multiple);
        assert!(edit(
            &repo.0,
            Change {
                op: Edit::Url,
                name: "origin".into(),
                value: "https://example.invalid/replace".into(),
                version: entry.version
            }
        )
        .is_err());
    }

    #[test]
    fn reject_unsafe_addresses() {
        for url in [
            "https://secret@host/repo",
            "https://host/path?token=secret",
            "ext::command",
            "--option",
            "ssh://user:pass@host/repo",
            "git@-host:path",
        ] {
            assert!(validate_url(url).is_err());
        }
        for url in [
            "https://host/org/project.git",
            "ssh://git@host:2222/repo",
            "git@host:repo.git",
            "/tmp/testing repo",
        ] {
            assert!(validate_url(url).is_ok());
        }
    }
}
