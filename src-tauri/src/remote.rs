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
    Push,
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
        RemoteOp::Push => {
            let target_remote = if remote.is_empty() { "origin" } else { remote };
            check_name(target_remote, "远程名")?;
            let target_branch = if branch.is_empty() {
                git(p, &["symbolic-ref", "--short", "HEAD"])
                    .map_err(|_| "当前处于 HEAD 分离状态，请先切换到本地分支")?
                    .trim()
                    .to_owned()
            } else {
                check_name(branch, "分支名")?;
                branch.to_owned()
            };
            git_with_timeout(
                p,
                &["push", "-u", target_remote, &target_branch],
                REMOTE_TIMEOUT,
            )?;
            Ok(format!("已推送 {target_branch} 到 {target_remote}"))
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
