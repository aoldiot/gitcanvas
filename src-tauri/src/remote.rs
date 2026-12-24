use crate::{
    git, git_with_timeout,
    merge::{clean, WRITES},
    run_blocking,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const REMOTE_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Serialize, Debug)]
pub struct RemoteEntry {
    pub name: String,
    pub url: String,
}

#[derive(Serialize, Debug)]
pub struct RemoteBranch {
    pub full: String,
    pub remote: String,
    pub name: String,
    pub oid: String,
    pub title: String,
    pub author: String,
    pub time: i64,
}

#[derive(Serialize, Debug)]
pub struct RemoteInfo {
    pub remotes: Vec<RemoteEntry>,
    pub branches: Vec<RemoteBranch>,
    pub upstream: String,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteOp {
    Fetch,
    Pull,
    Checkout,
    Delete,
}

pub(crate) fn inspect_remotes(p: &str) -> Result<RemoteInfo, String> {
    let raw_remotes = git(p, &["remote", "-v"]).unwrap_or_default();
    let mut remotes: Vec<RemoteEntry> = Vec::new();
    for line in raw_remotes.lines() {
        let mut parts = line.split_whitespace();
        if let (Some(name), Some(url)) = (parts.next(), parts.next()) {
            if !remotes.iter().any(|r| r.name == name) {
                remotes.push(RemoteEntry {
                    name: name.to_owned(),
                    url: url.to_owned(),
                });
            }
        }
    }

    let raw_branches = git(
        p,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:lstrip=2)%00%(objectname)%00%(subject)%00%(authorname)%00%(authordate:unix)",
            "refs/remotes/",
        ],
    )
    .unwrap_or_default();
    let mut branches = Vec::new();
    for line in raw_branches.lines().filter(|l| !l.is_empty()) {
        let parts: Vec<&str> = line.split('\0').collect();
        if parts.len() < 5 {
            continue;
        }
        let full = parts[0];
        if full.ends_with("/HEAD") || !full.contains('/') {
            continue;
        }
        let (remote, name) = full.split_once('/').unwrap();
        branches.push(RemoteBranch {
            full: full.to_owned(),
            remote: remote.to_owned(),
            name: name.to_owned(),
            oid: parts[1].to_owned(),
            title: parts[2].to_owned(),
            author: parts[3].to_owned(),
            time: parts[4].parse().unwrap_or(0),
        });
    }

    let upstream = git(
        p,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .map(|s| s.trim().to_owned())
    .unwrap_or_default();
    let (ahead, behind) = if !upstream.is_empty() {
        git(
            p,
            &[
                "rev-list",
                "--left-right",
                "--count",
                &format!("{upstream}...HEAD"),
            ],
        )
        .ok()
        .and_then(|out| {
            let mut it = out.split_whitespace();
            let b = it.next()?.parse().ok()?;
            let a = it.next()?.parse().ok()?;
            Some((a, b))
        })
        .unwrap_or((0, 0))
    } else {
        (0, 0)
    };

    Ok(RemoteInfo {
        remotes,
        branches,
        upstream,
        ahead,
        behind,
    })
}

fn check_name(s: &str, label: &str) -> Result<(), String> {
    if s.is_empty() || s.starts_with('-') || s.trim() != s {
        return Err(format!("{label}无效"));
    }
    Ok(())
}

fn config(p: &str, key: &str) -> Result<Option<String>, String> {
    let out = crate::git_output(p, &["config", "--get", key])?;
    match out.status.code() {
        Some(1) => Ok(None),
        Some(0) => Ok(Some(
            String::from_utf8(out.stdout)
                .map_err(|_| "配置编码无效")?
                .trim_end()
                .into(),
        )),
        _ => Err(format!("无法读取配置 {key}")),
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub(crate) struct PushTarget {
    remote: String,
    branch: String,
    destination: String,
    head: String,
    track: bool,
    endpoint: String,
}

pub(crate) fn targets(p: &str) -> Result<Vec<PushTarget>, String> {
    let (branch, head) = crate::merge::ready(p)?;
    let upstream = config(p, &format!("branch.{branch}.remote"))?;
    let merge = config(p, &format!("branch.{branch}.merge"))?;
    let preferred = config(p, &format!("branch.{branch}.pushRemote"))?
        .or(config(p, "remote.pushDefault")?)
        .or(upstream.clone());
    let mode = config(p, "push.default")?
        .unwrap_or_else(|| "simple".into())
        .to_ascii_lowercase();
    if !matches!(
        mode.as_str(),
        "upstream" | "tracking" | "simple" | "current"
    ) {
        return Err(format!("push.default={mode}，请在终端明确指定推送范围。"));
    }
    let mut choices = Vec::new();
    for remote in git(p, &["remote"])?.lines() {
        if preferred.as_deref().is_some_and(|name| name != remote) {
            continue;
        }
        check_name(remote, "远程名")?;
        let same = upstream.as_deref() == Some(remote);
        let destination = if same && mode != "current" {
            match merge.as_deref() {
                Some(reference) => reference
                    .strip_prefix("refs/heads/")
                    .ok_or("上游不是普通分支")?,
                None => &branch,
            }
        } else {
            &branch
        };
        if (mode == "upstream" || mode == "tracking") && !same && upstream.is_some() {
            return Err("推送配置与上游不一致，请检查 Git 配置".into());
        }
        // Bind confirmation to the resolved push address without returning credentials.
        use std::hash::{Hash, Hasher};
        let mut digest = std::collections::hash_map::DefaultHasher::new();
        git(p, &["remote", "get-url", "--push", "--all", remote])?.hash(&mut digest);
        choices.push(PushTarget {
            endpoint: format!("{:x}", digest.finish()),
            remote: remote.into(),
            branch: branch.clone(),
            destination: destination.into(),
            head: head.clone(),
            track: merge.is_none() && (same || upstream.is_none()),
        });
    }
    if choices.is_empty() {
        return Err("未找到配置的推送远程，请先检查仓库设置。".into());
    }
    Ok(choices)
}

#[tauri::command]
pub async fn push_targets(path: String) -> Result<Vec<PushTarget>, String> {
    run_blocking(move || targets(&path)).await
}

pub(crate) fn push(p: &str, target: &PushTarget) -> Result<String, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    if !targets(p)?.contains(target) {
        return Err("分支或推送配置已变化，请刷新后重试。".into());
    }
    let remote = &target.remote;
    if config(p, &format!("remote.{remote}.push"))?.is_some()
        || git(
            p,
            &[
                "config",
                "--bool",
                "--default",
                "false",
                &format!("remote.{remote}.mirror"),
            ],
        )?
        .trim()
            == "true"
        || git(p, &["remote", "get-url", "--push", "--all", remote])?
            .lines()
            .count()
            != 1
    {
        return Err("存在自定义推送规则、镜像或多个推送地址，请在终端核对后推送。".into());
    }
    let dest = format!("refs/heads/{}", target.destination);
    git(p, &["check-ref-format", &dest])?;
    let spec = format!("refs/heads/{}:{dest}", target.branch);
    let mut args = vec!["push"];
    if target.track {
        args.push("--set-upstream");
    }
    args.extend(["--", remote, &spec]);
    git_with_timeout(p, &args, REMOTE_TIMEOUT)?;
    Ok(format!(
        "已推送 {} 到 {remote}/{}",
        target.branch, target.destination
    ))
}

#[tauri::command]
pub async fn push_branch(path: String, target: PushTarget) -> Result<String, String> {
    run_blocking(move || push(&path, &target)).await
}

pub(crate) fn run_remote(
    p: &str,
    op: RemoteOp,
    remote: &str,
    branch: &str,
    local: &str,
) -> Result<String, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    match op {
        RemoteOp::Fetch => {
            if remote.is_empty() {
                git_with_timeout(p, &["fetch", "--all", "--prune"], REMOTE_TIMEOUT)?;
                Ok("已获取全部远程分支更新".into())
            } else {
                check_name(remote, "远程名")?;
                git_with_timeout(p, &["fetch", "--prune", remote], REMOTE_TIMEOUT)?;
                Ok(format!("已获取 {remote} 的更新"))
            }
        }
        RemoteOp::Pull => {
            let (current, _) = clean(p)?;
            git_with_timeout(p, &["pull", "--no-edit", "--no-autostash"], REMOTE_TIMEOUT)?;
            Ok(format!("已拉取远程更新到 {current}"))
        }
        RemoteOp::Checkout => {
            clean(p)?;
            check_name(remote, "远程名")?;
            check_name(branch, "远程分支名")?;
            let local_name = if local.trim().is_empty() {
                branch
            } else {
                local.trim()
            };
            check_name(local_name, "本地分支名")?;
            git(p, &["check-ref-format", &format!("refs/heads/{local_name}")])
                .map_err(|_| "本地分支名无效")?;
            let remote_ref = format!("{remote}/{branch}");
            if git(
                p,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{local_name}"),
                ],
            )
            .is_ok()
            {
                return Err(format!("本地分支 {local_name} 已存在，请换一个名称或直接切换。"));
            }
            git(
                p,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "-b",
                    local_name,
                    "--track",
                    &remote_ref,
                ],
            )?;
            Ok(format!("已检出并切换到 {local_name}"))
        }
        RemoteOp::Delete => {
            check_name(remote, "远程名")?;
            check_name(branch, "远程分支名")?;
            git_with_timeout(
                p,
                &["push", remote, "--delete", branch],
                REMOTE_TIMEOUT,
            )?;
            Ok(format!("已删除远程分支 {remote}/{branch}"))
        }
    }
}

#[derive(Serialize, Debug)]
pub struct PushPreview {
    pub branch: String,
    pub remote: String,
    pub upstream: String,
    pub base_oid: String,
    pub head_oid: String,
    pub commits: String,
}

fn check_rev(rev: &str) -> Result<(), String> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains('\0') {
        return Err("无效的提交引用".into());
    }
    Ok(())
}

pub(crate) fn preview_push(p: &str, remote: &str) -> Result<PushPreview, String> {
    let branch = git(p, &["symbolic-ref", "--short", "HEAD"])
        .map_err(|_| "当前处于 HEAD 分离状态，请先切换到本地分支")?
        .trim()
        .to_owned();
    let head_oid = git(p, &["rev-parse", "HEAD"])?.trim().to_owned();
    let target_remote = if remote.trim().is_empty() {
        git(p, &["remote"])
            .ok()
            .and_then(|s| s.lines().next().map(|l| l.trim().to_owned()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "origin".into())
    } else {
        remote.trim().to_owned()
    };
    let upstream = git(
        p,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .map(|s| s.trim().to_owned())
    .unwrap_or_default();

    let base_oid = if !upstream.is_empty() {
        git(p, &["rev-parse", &upstream])
            .map(|s| s.trim().to_owned())
            .unwrap_or_default()
    } else {
        let candidate = format!("refs/remotes/{target_remote}/{branch}");
        git(p, &["rev-parse", "--verify", &candidate])
            .map(|s| s.trim().to_owned())
            .unwrap_or_default()
    };

    let commits = if !base_oid.is_empty() {
        git(
            p,
            &[
                "log",
                "--no-show-signature",
                "--topo-order",
                "-60",
                "--format=%H%x00%s%x00%an%x00%at%x00%P",
                &format!("{base_oid}..{head_oid}"),
                "--",
            ],
        )?
    } else {
        git(
            p,
            &[
                "log",
                "--no-show-signature",
                "--topo-order",
                "-60",
                "--format=%H%x00%s%x00%an%x00%at%x00%P",
                &head_oid,
                "--",
            ],
        )?
    };

    Ok(PushPreview {
        branch,
        remote: target_remote,
        upstream,
        base_oid,
        head_oid,
        commits,
    })
}

#[tauri::command]
pub async fn push_preview(path: String, remote: String) -> Result<PushPreview, String> {
    run_blocking(move || preview_push(&path, &remote)).await
}

#[tauri::command]
pub async fn commit_list(path: String, base: String, tip: String) -> Result<String, String> {
    check_rev(&tip)?;
    if !base.is_empty() {
        check_rev(&base)?;
    }
    run_blocking(move || {
        let range = if base.is_empty() {
            tip
        } else {
            format!("{base}..{tip}")
        };
        git(
            &path,
            &[
                "log",
                "--no-show-signature",
                "--topo-order",
                "-60",
                "--format=%H%x00%s%x00%an%x00%at%x00%P",
                &range,
                "--",
            ],
        )
    })
    .await
}

#[tauri::command]
pub async fn commit_files(path: String, oid: String, base: String) -> Result<String, String> {
    check_rev(&oid)?;
    if !base.is_empty() {
        check_rev(&base)?;
    }
    run_blocking(move || {
        if !base.is_empty() {
            git(
                &path,
                &[
                    "-c",
                    "core.quotePath=false",
                    "diff",
                    "--no-ext-diff",
                    "--name-status",
                    &base,
                    &oid,
                    "--",
                ],
            )
        } else {
            git(
                &path,
                &[
                    "-c",
                    "core.quotePath=false",
                    "diff-tree",
                    "--no-commit-id",
                    "--name-status",
                    "-r",
                    "--root",
                    "-m",
                    "--first-parent",
                    &oid,
                ],
            )
        }
    })
    .await
}

#[tauri::command]
pub async fn commit_file_diff(
    path: String,
    oid: String,
    base: String,
    file: String,
) -> Result<String, String> {
    check_rev(&oid)?;
    if !base.is_empty() {
        check_rev(&base)?;
    }
    run_blocking(move || {
        let out = if !base.is_empty() {
            git(
                &path,
                &[
                    "-c",
                    "core.quotePath=false",
                    "diff",
                    "--no-ext-diff",
                    &base,
                    &oid,
                    "--",
                    &file,
                ],
            )?
        } else {
            git(
                &path,
                &[
                    "-c",
                    "core.quotePath=false",
                    "show",
                    "--no-ext-diff",
                    "--first-parent",
                    "--format=",
                    &oid,
                    "--",
                    &file,
                ],
            )?
        };
        if out.trim().is_empty() {
            Ok("(无文本差异或二进制文件)".into())
        } else {
            Ok(out)
        }
    })
    .await
}

#[tauri::command]
pub async fn remote_info(path: String) -> Result<RemoteInfo, String> {
    run_blocking(move || inspect_remotes(&path)).await
}

#[tauri::command]
pub async fn remote_action(
    path: String,
    op: RemoteOp,
    remote: String,
    branch: String,
    local: String,
) -> Result<String, String> {
    run_blocking(move || run_remote(&path, op, &remote, &branch, &local)).await
}
