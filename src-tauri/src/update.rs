use crate::{
    git, git_with_timeout,
    merge::{ready, WRITES},
    run_blocking,
};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

#[derive(Deserialize)]
pub struct Target {
    pub name: String,
    pub oid: String,
    pub head: bool,
    pub upstream: String,
}

// Only accept the same local tip and tracking relationship shown in the dialog.
fn inspect(p: &str, t: &Target) -> Result<(String, String), String> {
    let local = format!("refs/heads/{}", t.name);
    git(p, &["check-ref-format", &local])?;
    let format = concat!(
        "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream)%00",
        "%(upstream:remotename)%00%(upstream:remoteref)%00%(symref)%00%(worktreepath)"
    );
    let data = git(p, &["for-each-ref", format, &local])?;
    let fields: Vec<_> = data.trim_end_matches('\n').split('\0').collect();
    let [name, oid, head, upstream, remote, source, sym, worktree] = fields.as_slice() else {
        return Err("分支已变化，请刷新后重试".into());
    };
    if *name != local
        || *oid != t.oid
        || (*head == "*") != t.head
        || !sym.is_empty()
        || *upstream != format!("refs/remotes/{}", t.upstream)
    {
        return Err("分支或跟踪关系已变化，请刷新后重试".into());
    }
    if !t.head && !worktree.is_empty() {
        return Err("已在其他工作树签出".into());
    }
    if remote.is_empty()
        || *remote == "."
        || remote.starts_with('-')
        || !source.starts_with("refs/heads/")
    {
        return Err("上游不是远程分支".into());
    }
    Ok((remote.to_string(), format!("+{source}:{upstream}")))
}

fn fetch(p: &str, remote: &str, specs: &[&str]) -> Result<(), String> {
    // Ignore configured destination refspecs so fetch cannot move unrelated branches.
    let mut args = vec![
        "fetch",
        "--atomic",
        "--no-tags",
        "--no-prune",
        "--no-write-fetch-head",
        "--refmap=",
        "--",
        remote,
    ];
    args.extend_from_slice(specs);
    git_with_timeout(p, &args, Duration::from_secs(60)).map(|_| ())
}

fn advance(p: &str, t: &Target, expected: &(String, String)) -> Result<String, String> {
    let reference = format!("refs/remotes/{}", t.upstream);
    let tip = git(p, &["show-ref", "--verify", "--hash", &reference])?;
    let tip = tip.trim();
    let counts = git(
        p,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{}...{tip}", t.oid),
        ],
    )?;
    let (ahead, behind) = counts.trim().split_once('\t').ok_or("无法比较分支")?;
    if &inspect(p, t)? != expected {
        return Err("上游已变化，请重试".into());
    }
    if behind == "0" {
        return Ok(if ahead == "0" {
            "已是最新".into()
        } else {
            format!("本地领先 {ahead} 个提交")
        });
    }
    if ahead != "0" {
        return Err("已分叉，请切换到该分支后拉取".into());
    }
    if t.head {
        crate::pull::install(p, &t.name, &t.oid, tip, false)?;
    } else {
        git(
            p,
            &[
                "update-ref",
                "--no-deref",
                "-m",
                "GitCanvas: fast-forward",
                &format!("refs/heads/{}", t.name),
                tip,
                &t.oid,
            ],
        )?;
    }
    Ok(format!("已更新 {behind} 个提交"))
}

pub(crate) fn update(p: &str, targets: Vec<Target>) -> Result<Vec<String>, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    ready(p)?;
    let remotes = git(p, &["remote"])?;
    let mut groups = BTreeMap::<String, BTreeSet<String>>::new();
    let plans: Vec<_> = targets
        .iter()
        .map(|t| {
            if t.upstream.is_empty() {
                return Err("未设置远程上游".to_string());
            }
            let (remote, spec) = inspect(p, t)?;
            if !remotes.lines().any(|r| r == remote) {
                return Err("远程仓库不存在".into());
            }
            groups
                .entry(remote.clone())
                .or_default()
                .insert(spec.clone());
            Ok((remote, spec))
        })
        .collect();
    let mut fetched = BTreeMap::new();
    for (remote, specs) in groups {
        let refs: Vec<_> = specs.iter().map(String::as_str).collect();
        let result = fetch(p, &remote, &refs);
        for spec in &specs {
            // A deleted upstream must not block other branches or reuse a stale tip.
            let status = if specs.len() > 1
                && result.as_ref().is_err_and(|error| {
                    error.contains("couldn't find remote ref") || error.contains("无法找到远程引用")
                }) {
                fetch(p, &remote, &[spec])
            } else {
                result.clone()
            };
            fetched.insert((remote.clone(), spec.clone()), status);
        }
    }
    Ok(targets
        .iter()
        .zip(plans)
        .map(|(t, plan)| {
            plan.and_then(|key| {
                fetched[&key]
                    .as_ref()
                    .map_err(|e| format!("获取失败 · {e}"))?;
                advance(p, t, &key)
            })
            .unwrap_or_else(|e| format!("未更新 · {}", e.trim()))
        })
        .collect())
}

#[tauri::command]
pub async fn update_branches(path: String, targets: Vec<Target>) -> Result<Vec<String>, String> {
    run_blocking(move || update(&path, targets)).await
}
