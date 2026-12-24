use crate::{
    conflict::{self, ConflictFile, Conflicts, FileResolution},
    git, git_output, git_with_timeout,
    merge::{clean, ready, WRITES},
    remote::config,
    run_blocking,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(90);
const STALE: &str = "本地分支、远程地址或提交已变化，请重新获取并预览。";
static NEXT: AtomicUsize = AtomicUsize::new(1);
// Only a server-prepared result can be applied. Never accept an arbitrary new HEAD from the UI.
static SESSION: Mutex<Option<Session>> = Mutex::new(None);

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Strategy {
    Merge,
    Rebase,
    Ff,
}

#[derive(Serialize)]
pub struct Options {
    current: String,
    head: String,
    remotes: Vec<String>,
    remote: String,
    branch: String,
    strategy: Strategy,
    restore: Option<String>,
}

fn recovery_ref(branch: &str, after: &str) -> String {
    format!("refs/gitcanvas/pull/{after}/{branch}")
}

fn options(p: &str) -> Result<Options, String> {
    let (current, head) = ready(p)?;
    let remotes: Vec<String> = git(p, &["remote"])?.lines().map(str::to_owned).collect();
    let remote = config(p, &format!("branch.{current}.remote"))?
        .filter(|v| remotes.contains(v))
        .unwrap_or_default();
    let branch = config(p, &format!("branch.{current}.merge"))?
        .and_then(|v| v.strip_prefix("refs/heads/").map(str::to_owned))
        .unwrap_or_default();
    let rebase = config(p, &format!("branch.{current}.rebase"))?
        .or(config(p, "pull.rebase")?)
        .unwrap_or_default();
    let strategy = if config(p, "pull.ff")?.as_deref() == Some("only") {
        Strategy::Ff
    } else if matches!(
        rebase.to_lowercase().as_str(),
        "true" | "yes" | "on" | "1" | "merges" | "interactive"
    ) {
        Strategy::Rebase
    } else {
        Strategy::Merge
    };
    let restore = git(
        p,
        &[
            "show-ref",
            "--verify",
            "--hash",
            &recovery_ref(&current, &head),
        ],
    )
    .ok()
    .map(|v| v.trim().into());
    Ok(Options {
        current,
        head,
        remotes,
        remote,
        branch,
        strategy,
        restore,
    })
}

fn endpoint(p: &str, remote: &str) -> Result<String, String> {
    if remote.is_empty()
        || remote.starts_with('-')
        || !git(p, &["remote"])?.lines().any(|r| r == remote)
    {
        return Err("请选择已配置的远程仓库".into());
    }
    git(p, &["remote", "get-url", remote])
}

fn branches(p: &str, remote: &str) -> Result<Vec<String>, String> {
    endpoint(p, remote)?;
    let refs = git_with_timeout(p, &["ls-remote", "--heads", "--refs", remote], TIMEOUT)?;
    Ok(refs
        .lines()
        .filter_map(|l| l.split_once("\trefs/heads/").map(|(_, b)| b.to_owned()))
        .collect())
}

#[derive(Deserialize, Clone)]
pub struct Request {
    current: String,
    head: String,
    remote: String,
    branch: String,
    strategy: Strategy,
    #[serde(default)]
    cached: Option<String>,
}

#[derive(Clone)]
struct Answer {
    commit: String,
    files: Conflicts,
    values: Vec<FileResolution>,
}

#[derive(Clone)]
struct Session {
    token: usize,
    path: String,
    request: Request,
    url: String,
    tip: String,
    base: String,
    incoming: usize,
    local: usize,
    force_merge: bool,
    preserve_merges: bool,
    answers: Vec<Answer>,
    pending: Option<(String, Conflicts)>,
    result: Option<String>,
}

#[derive(Serialize)]
pub struct Preview {
    token: usize,
    tip: String,
    base: String,
    incoming: usize,
    local: usize,
    force_merge: bool,
    preserve_merges: bool,
    result: Option<String>,
    conflict_commit: String,
    files: Vec<ConflictFile>,
    resolved: usize,
    commits: String,
}

fn history(p: &str, head: &str, tip: &str, skip: usize) -> Result<String, String> {
    git(
        p,
        &[
            "log",
            "--no-show-signature",
            "--topo-order",
            "-60",
            &format!("--skip={skip}"),
            "--format=%H%x00%s%x00%an%x00%at%x00%P",
            &format!("{head}..{tip}"),
            "--",
        ],
    )
}

fn check_local(p: &str, r: &Request) -> Result<(), String> {
    if clean(p)? != (r.current.clone(), r.head.clone()) {
        return Err(STALE.into());
    }
    Ok(())
}

fn tracking(r: &Request) -> String {
    format!("refs/remotes/{}/{}", r.remote, r.branch)
}

fn prepare(p: &str, r: Request) -> Result<Session, String> {
    check_local(p, &r)?;
    let url = endpoint(p, &r.remote)?;
    let source = format!("refs/heads/{}", r.branch);
    let dest = tracking(&r);
    git(p, &["check-ref-format", &source])?;
    git(p, &["check-ref-format", &dest])?;
    if r.branch == "HEAD" || git(p, &["symbolic-ref", "-q", &dest]).is_ok() {
        return Err("不能使用远程符号引用".into());
    }
    if r.cached.is_some() && r.strategy != Strategy::Merge {
        return Err("本地跟踪记录仅支持合并".into());
    }
    if r.cached.is_none() {
        // Fetch just the chosen branch. Do not let a custom refspec write local branches.
        git_with_timeout(
            p,
            &[
                "fetch",
                "--no-tags",
                "--no-prune",
                "--no-write-fetch-head",
                "--no-recurse-submodules",
                "--refmap=",
                &r.remote,
                &format!("+{source}:{dest}"),
            ],
            TIMEOUT,
        )?;
    }
    let tip = git(p, &["show-ref", "--verify", "--hash", &dest])?
        .trim()
        .to_owned();
    if r.cached.as_ref().is_some_and(|old| old != &tip) {
        return Err(STALE.into());
    }
    let base = git(p, &["merge-base", &r.head, &tip])
        .map_err(|_| "没有共同祖先，无法拉取。")?
        .trim()
        .to_owned();
    let counts = git(
        p,
        &[
            "rev-list",
            "--left-right",
            "--count",
            &format!("{}...{tip}", r.head),
        ],
    )?;
    let mut numbers = counts
        .split_whitespace()
        .filter_map(|v| v.parse::<usize>().ok());
    let local = numbers.next().ok_or("无法统计本地提交")?;
    let incoming = numbers.next().ok_or("无法统计远程提交")?;
    let force_merge = r.strategy == Strategy::Merge
        && matches!(
            config(p, "pull.ff")?
                .unwrap_or_default()
                .to_ascii_lowercase()
                .as_str(),
            "false" | "no" | "0" | "off"
        );
    let preserve_merges = r.strategy == Strategy::Rebase
        && config(p, &format!("branch.{}.rebase", r.current))?
            .or(config(p, "pull.rebase")?)
            .as_deref()
            == Some("merges");
    Ok(Session {
        token: 0,
        force_merge,
        preserve_merges,
        path: p.into(),
        request: r,
        url,
        tip,
        base,
        incoming,
        local,
        answers: vec![],
        pending: None,
        result: None,
    })
}

impl Session {
    fn validate(&self) -> Result<(), String> {
        let p = &self.path;
        let r = &self.request;
        check_local(p, r)?;
        if endpoint(p, &r.remote)? != self.url
            || git(p, &["show-ref", "--verify", "--hash", &tracking(r)])?.trim() != self.tip
        {
            return Err(STALE.into());
        }
        Ok(())
    }

    fn simulate(&mut self) -> Result<Preview, String> {
        self.validate()?;
        let mut files = vec![];
        self.pending = None;
        self.result = None;
        if self.incoming > 0 {
            if self.local == 0 && !self.force_merge {
                self.result = Some(self.tip.clone());
            } else if self.request.strategy != Strategy::Ff {
                files = self.sandbox(false)?;
            }
        }
        let commits = history(&self.path, &self.request.head, &self.tip, 0)?;
        self.token = NEXT.fetch_add(1, Ordering::Relaxed);
        Ok(Preview {
            token: self.token,
            tip: self.tip.clone(),
            base: self.base.clone(),
            incoming: self.incoming,
            local: self.local,
            force_merge: self.force_merge,
            preserve_merges: self.preserve_merges,
            result: self.result.clone(),
            conflict_commit: self
                .pending
                .as_ref()
                .map(|v| v.0.clone())
                .unwrap_or_default(),
            files,
            resolved: self.answers.len(),
            commits,
        })
    }

    // Recreate the detached tree on each continuation so cancelling, switching
    // strategies or closing the dialog never leaves a rebase in the real checkout.
    fn sandbox(&mut self, applying: bool) -> Result<Vec<ConflictFile>, String> {
        let dir = conflict::scratch()?;
        let path = dir.join("work");
        let w = path.to_str().ok_or("临时路径编码无效")?;
        if let Err(e) = git(
            &self.path,
            &[
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "--detach",
                w,
                &self.request.head,
            ],
        ) {
            let _ = fs::remove_dir(&dir);
            return Err(e);
        }
        let result = self.replay(w, &dir, applying);
        git(&self.path, &["worktree", "remove", "--force", w])
            .map_err(|e| format!("清理临时工作树失败 {w}：{e}"))?;
        fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
        result
    }

    fn replay(
        &mut self,
        w: &str,
        dir: &std::path::Path,
        applying: bool,
    ) -> Result<Vec<ConflictFile>, String> {
        let r = &self.request;
        let rebase = r.strategy == Strategy::Rebase;
        let run = |args: &[&str]| {
            let mut flags = vec![
                "-c",
                "rerere.enabled=false",
                "-c",
                "rebase.updateRefs=false",
                "-c",
                "rebase.autoSquash=false",
                "-c",
                "rebase.missingCommitsCheck=error",
                "-c",
                "merge.autoStash=false",
            ];
            if !applying {
                flags.extend([
                    "-c",
                    "core.hooksPath=/dev/null",
                    "-c",
                    "commit.gpgSign=false",
                ]);
            }
            flags.extend_from_slice(args);
            crate::git_output_with_timeout(w, &flags, TIMEOUT)
        };
        let mut out = if rebase {
            run(&[
                "rebase",
                "--merge",
                "--no-autostash",
                "--no-update-refs",
                "--no-fork-point",
                if self.preserve_merges {
                    "--rebase-merges"
                } else {
                    "--no-rebase-merges"
                },
                "--empty=keep",
                &self.tip,
            ])?
        } else {
            run(&[
                "merge",
                "--no-ff",
                "--no-commit",
                "--no-autostash",
                "--no-squash",
                "--",
                &self.tip,
            ])?
        };
        let mut step = 0;
        while !out.status.success() {
            let index = git_output(w, &["ls-files", "-u", "-z"])?;
            if !index.status.success() || index.stdout.is_empty() {
                return Err(format!(
                    "模拟拉取失败，当前分支未改变。\n{}",
                    String::from_utf8_lossy(&out.stderr)
                ));
            }
            let stages = conflict::stages(&index.stdout, false)?;
            let commit = git(
                w,
                &[
                    "rev-parse",
                    "--verify",
                    if rebase { "REBASE_HEAD" } else { "MERGE_HEAD" },
                ],
            )?
            .trim()
            .to_owned();
            let Some(answer) = self.answers.get(step) else {
                let files = conflict::describe(w, &stages)?;
                self.pending = Some((commit, stages));
                return Ok(files);
            };
            if answer.commit != commit || answer.files != stages {
                return Err("冲突内容已变化，请重新预览。".into());
            }
            conflict::resolve_index(w, dir, &stages, &answer.values)?;
            step += 1;
            if !rebase {
                break;
            }
            out = run(&["rebase", "--continue"])?;
        }
        if step != self.answers.len() {
            return Err("冲突进度已变化，请重新预览。".into());
        }
        if !rebase {
            let msg = format!(
                "Merge remote-tracking branch '{}/{}' into {}",
                r.remote, r.branch, r.current
            );
            let commit = run(&["commit", "--no-edit", "-m", &msg])?;
            if !commit.status.success() {
                return Err(format!(
                    "合并提交未通过，请检查提交钩子或签名设置。{}",
                    String::from_utf8_lossy(&commit.stderr)
                ));
            }
            if git(w, &["show", "-s", "--format=%P", "HEAD"])?.trim()
                != format!("{} {}", r.head, self.tip)
            {
                return Err("合并父提交异常，已停止".into());
            }
        }
        git(w, &["merge-base", "--is-ancestor", &self.tip, "HEAD"])?;
        self.result = Some(git(w, &["rev-parse", "HEAD"])?.trim().into());
        Ok(vec![])
    }
}

// Git may replace ignored files during a two-tree checkout. Check incoming
// paths and parent components on disk, including dangling symlinks.
fn check_collisions(p: &str, old: &str, new: &str) -> Result<(), String> {
    let root = git(p, &["rev-parse", "--show-toplevel"])?;
    let root = std::path::Path::new(root.trim_end_matches(['\r', '\n']));
    let out = git_output(
        p,
        &[
            "diff",
            "--no-ext-diff",
            "--no-renames",
            "--diff-filter=A",
            "--name-only",
            "-z",
            old,
            new,
            "--",
        ],
    )?;
    if !out.status.success() {
        return Err("无法检查目标文件".into());
    }
    for raw in out.stdout.split(|b| *b == 0).filter(|v| !v.is_empty()) {
        let file = std::str::from_utf8(raw).map_err(|_| "目标路径编码无效")?;
        let path = root.join(file);
        let mut cursor = root.to_owned();
        for part in std::path::Path::new(file).components() {
            cursor.push(part);
            match fs::symlink_metadata(&cursor) {
                Ok(meta) if cursor != path && meta.is_dir() => {}
                Ok(_) => return Err(format!("已有文件或目录可能被覆盖，请先移走：{file}")),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    Ok(())
}

// Update the checked-out branch only if its old value is still the previewed one.
pub(crate) fn install(p: &str, branch: &str, old: &str, new: &str, restoring: bool) -> Result<(), String> {
    if clean(p)? != (branch.to_owned(), old.to_owned()) {
        return Err(STALE.into());
    }
    check_collisions(p, old, new)?;
    let reference = format!("refs/heads/{branch}");
    let (message, backup) = if restoring {
        (
            "GitCanvas: restore before pull",
            format!("delete {} {new}", recovery_ref(branch, old)),
        )
    } else {
        (
            "GitCanvas: pull",
            format!("update {} {old}", recovery_ref(branch, new)),
        )
    };
    // Store or consume the recovery reference atomically with the branch update.
    let dir = conflict::scratch()?;
    let file = dir.join("transaction");
    let input = fs::write(&file, format!("update {reference} {new} {old}\n{backup}\n"))
        .and_then(|_| fs::File::open(&file));
    let _ = fs::remove_dir_all(&dir);
    let input = input.map_err(|e| e.to_string())?;
    git(p, &["read-tree", "-m", "-u", old, new])?;
    let result = (|| {
        if git(p, &["symbolic-ref", "HEAD"])?.trim() != reference {
            return Err(STALE.into());
        }
        let out = crate::git_with_input(
            p,
            &["update-ref", "--no-deref", "-m", message, "--stdin"],
            TIMEOUT,
            input.into(),
        )?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).into_owned());
        }
        Ok(())
    })();
    if let Err(err) = result {
        if ready(p).ok() == Some((branch.to_owned(), old.to_owned())) {
            git(p, &["read-tree", "-m", "-u", new, old])
                .map_err(|e| format!("更新失败，请检查暂存区和工作区。{err} {e}"))?;
        }
        return Err(format!("分支更新失败，请检查当前工作区。{err}"));
    }
    if clean(p)? != (branch.to_owned(), new.to_owned()) {
        return Err("分支已更新，请检查工作区状态。".into());
    }
    Ok(())
}

impl Session {
    fn resume(&mut self, values: Vec<FileResolution>) -> Result<Preview, String> {
        let (commit, files) = self.pending.take().ok_or("当前没有待处理冲突")?;
        self.answers.push(Answer {
            commit,
            files,
            values,
        });
        match self.simulate() {
            Ok(v) => Ok(v),
            Err(e) => {
                if let Some(a) = self.answers.pop() {
                    self.pending = Some((a.commit, a.files));
                }
                self.result = None;
                Err(e)
            }
        }
    }

    fn apply(&self) -> Result<String, String> {
        let p = &self.path;
        let r = &self.request;
        let new = self.result.as_deref().ok_or("没有可以应用的结果")?;
        self.validate()?;
        // Honour local hooks and signing on confirmation. Never publish a
        // different tree, even if a hook changes the temporary index.
        let mut confirmed = self.clone();
        if self.local > 0 || self.force_merge {
            confirmed.result = None;
            if !confirmed.sandbox(true)?.is_empty() {
                return Err(STALE.into());
            }
        }
        let final_id = confirmed.result.as_deref().ok_or(STALE)?;
        let trees = |oid: &str| {
            git(
                p,
                &[
                    "log",
                    "--no-show-signature",
                    "--format=%T",
                    "--topo-order",
                    &format!("{}..{oid}", self.tip),
                    "--",
                ],
            )
        };
        if trees(new)? != trees(final_id)? {
            return Err("实际提交内容与预览不一致，未更新本地分支。".into());
        }
        let new = final_id;
        if r.cached.is_none() {
            let source = format!("refs/heads/{}", r.branch);
            let remote =
                git_with_timeout(p, &["ls-remote", "--refs", &r.remote, &source], TIMEOUT)?;
            if !remote
                .lines()
                .any(|line| line.split_once('\t') == Some((self.tip.as_str(), source.as_str())))
            {
                return Err(STALE.into());
            }
        }
        self.validate()?;
        git(p, &["merge-base", "--is-ancestor", &self.tip, new])?;

        install(p, &r.current, &r.head, new, false)?;
        Ok(format!(
            "已{} {}/{} 到 {} · 引入 {} 个提交",
            if r.cached.is_some() {
                "合并"
            } else {
                "拉取"
            },
            r.remote,
            r.branch,
            r.current,
            self.incoming
        ))
    }
}

fn restore(p: &str, current: &str, head: &str, before: &str) -> Result<String, String> {
    let state = options(p)?;
    if state.current != current || state.head != head || state.restore.as_deref() != Some(before) {
        return Err("拉取记录已失效，当前分支未修改。".into());
    }
    install(p, current, head, before, true)?;
    Ok(format!("已将 {current} 恢复至远程更新前的提交，远程未修改"))
}

fn active(slot: &mut Option<Session>, token: usize) -> Result<&mut Session, String> {
    slot.as_mut()
        .filter(|s| s.token == token)
        .ok_or_else(|| "拉取预览已失效，请刷新。".into())
}

#[tauri::command]
pub async fn pull_options(path: String) -> Result<Options, String> {
    run_blocking(move || options(&path)).await
}

#[tauri::command]
pub async fn pull_branches(path: String, remote: String) -> Result<Vec<String>, String> {
    run_blocking(move || branches(&path, &remote)).await
}

#[tauri::command]
pub async fn pull_preview(path: String, request: Request) -> Result<Preview, String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        let mut session = prepare(&path, request)?;
        let preview = session.simulate()?;
        *SESSION.lock().map_err(|_| "预览状态异常")? = Some(session);
        Ok(preview)
    })
    .await
}

#[tauri::command]
pub async fn pull_continue(
    token: usize,
    resolutions: Vec<FileResolution>,
) -> Result<Preview, String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        let mut slot = SESSION.lock().map_err(|_| "预览状态异常")?;
        active(&mut slot, token)?.resume(resolutions)
    })
    .await
}

#[tauri::command]
pub async fn pull_cancel(token: usize) -> Result<(), String> {
    run_blocking(move || {
        let mut slot = SESSION.lock().map_err(|_| "预览状态异常")?;
        if active(&mut slot, token).is_ok() {
            *slot = None;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn pull_commits(token: usize, skip: usize) -> Result<String, String> {
    run_blocking(move || {
        let mut slot = SESSION.lock().map_err(|_| "预览状态异常")?;
        let s = active(&mut slot, token)?;
        history(&s.path, &s.request.head, &s.tip, skip)
    })
    .await
}

#[tauri::command]
pub async fn pull_apply(token: usize) -> Result<String, String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        let mut slot = SESSION.lock().map_err(|_| "预览状态异常")?;
        let msg = active(&mut slot, token)?.apply()?;
        *slot = None;
        Ok(msg)
    })
    .await
}

#[tauri::command]
pub async fn pull_restore(
    path: String,
    current: String,
    head: String,
    before: String,
) -> Result<String, String> {
    run_blocking(move || {
        let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
        restore(&path, &current, &head, &before)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Repo(String);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    impl Repo {
        fn new() -> Self {
            let repo = Self(conflict::scratch().unwrap().to_str().unwrap().into());
            repo.run(&["init", "-q", "-b", "main"]);
            for (key, value) in [
                ("user.name", "Test"),
                ("user.email", "test@example.org"),
                ("commit.gpgSign", "false"),
                ("core.hooksPath", "/dev/null"),
            ] {
                repo.run(&["config", key, value]);
            }
            repo.commit("base", "zero");
            repo.run(&["switch", "-qc", "topic"]);
            repo.commit("base", "upstream");
            repo.run(&["switch", "-q", "main"]);
            repo.run(&["remote", "add", "origin", &repo.0]);
            repo
        }
        fn run(&self, args: &[&str]) -> String {
            git(&self.0, args).unwrap().trim().into()
        }
        fn commit(&self, file: &str, text: &str) {
            fs::write(std::path::Path::new(&self.0).join(file), text).unwrap();
            self.run(&["add", file]);
            self.run(&["commit", "-qm", text]);
        }
        fn request(&self, strategy: Strategy) -> Request {
            Request {
                current: "main".into(),
                head: self.run(&["rev-parse", "HEAD"]),
                remote: "origin".into(),
                branch: "topic".into(),
                strategy,
                cached: None,
            }
        }
        fn plan(&self, strategy: Strategy) -> Session {
            prepare(&self.0, self.request(strategy)).unwrap()
        }
        fn unchanged(&self, head: &str) {
            assert_eq!(clean(&self.0).unwrap(), ("main".into(), head.into()));
            assert_eq!(
                self.run(&["worktree", "list", "--porcelain"])
                    .matches("worktree ")
                    .count(),
                1
            );
        }
    }

    #[test]
    fn fetch_respects_selected_remote_and_rejects_missing_branch() {
        let r = Repo::new();
        r.run(&["remote", "add", "mirror", &r.0]);
        r.run(&["config", "branch.main.remote", "origin"]);
        r.run(&["config", "branch.main.merge", "refs/heads/topic"]);
        r.run(&["config", "branch.main.rebase", "true"]);
        let o = options(&r.0).unwrap();
        assert_eq!(o.remote, "origin");
        assert_eq!(o.branch, "topic");
        assert_eq!(o.strategy, Strategy::Rebase);
        let mut req = r.request(Strategy::Merge);
        req.remote = "mirror".into();
        let mut session = prepare(&r.0, req.clone()).unwrap();
        let plan = session.simulate().unwrap();
        assert_eq!(r.run(&["rev-parse", "refs/remotes/mirror/topic"]), plan.tip);
        assert_eq!(r.run(&["config", "branch.main.remote"]), "origin");
        r.run(&["branch", "-D", "topic"]);
        assert!(session.apply().is_err());
        assert!(prepare(&r.0, req).is_err());
        r.unchanged(&o.head);
    }

    #[test]
    fn configured_no_ff_creates_merge_and_refuses_dirty_restore() {
        let r = Repo::new();
        r.run(&["config", "pull.ff", "false"]);
        let mut session = r.plan(Strategy::Merge);
        let plan = session.simulate().unwrap();
        assert!(plan.force_merge);
        session.apply().unwrap();
        let after = r.run(&["rev-parse", "HEAD"]);
        assert_eq!(
            r.run(&["show", "-s", "--format=%P", "HEAD"]),
            format!("{} {}", session.request.head, plan.tip)
        );
        fs::write(std::path::Path::new(&r.0).join("base"), "user edit").unwrap();
        assert!(restore(&r.0, "main", &after, &session.request.head).is_err());
        assert_eq!(r.run(&["rev-parse", "HEAD"]), after);
    }

    #[test]
    fn commit_pages_are_disjoint() {
        let r = Repo::new();
        let head = r.run(&["rev-parse", "HEAD"]);
        let tree = r.run(&["rev-parse", "HEAD^{tree}"]);
        let mut tip = head.clone();
        for n in 0..61 {
            tip = r.run(&["commit-tree", &tree, "-p", &tip, "-m", &n.to_string()]);
        }
        let page1 = history(&r.0, &head, &tip, 0).unwrap();
        let page2 = history(&r.0, &head, &tip, 60).unwrap();
        assert_eq!(page1.lines().count(), 60);
        assert_eq!(page2.lines().count(), 1);
        assert!(!page1.contains(page2.trim()));
    }

    #[cfg(unix)]
    #[test]
    fn hook_rejection_cannot_change_real_checkout() {
        use std::os::unix::fs::PermissionsExt;
        let r = Repo::new();
        r.commit("local", "only here");
        let dir = std::path::Path::new(&r.0).join(".git/hooks");
        fs::create_dir_all(&dir).unwrap();
        r.run(&["config", "core.hooksPath", dir.to_str().unwrap()]);
        let hook = dir.join("pre-commit");
        fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
        fs::set_permissions(hook, fs::Permissions::from_mode(0o755)).unwrap();
        let mut s = r.plan(Strategy::Merge);
        s.simulate().unwrap();
        assert!(s.apply().is_err());
        r.unchanged(&s.request.head);
        assert!(options(&r.0).unwrap().restore.is_none());
    }

    #[test]
    fn fetched_cherry_pick_keeps_both_history_counts() {
        let r = Repo::new();
        r.run(&["cherry-pick", "-x", "topic"]);
        let local = r.run(&["rev-parse", "HEAD"]);
        r.run(&["fetch", "-q", "origin", "topic"]);
        let remote = r.run(&["rev-parse", "origin/topic"]);
        let delta = crate::remote::delta(&r.0, &local, &remote, 0, 60).unwrap();
        assert_eq!((delta.incoming, delta.outgoing), (1, 1));
        assert_eq!(r.run(&["diff", "--name-only", &local, &remote]), "");
        assert_ne!(local, remote);
        r.unchanged(&local);
    }

    #[test]
    fn cached_merge_and_compare_work_offline() {
        let r = Repo::new();
        let fetched = r.plan(Strategy::Ff);
        let head = fetched.request.head.clone();
        let tip = fetched.tip.clone();
        let snapshot = crate::remote::delta(&r.0, &head, &tip, 0, 60).unwrap();
        assert_eq!((snapshot.incoming, snapshot.outgoing), (1, 0));
        assert_eq!(snapshot.base, head);
        assert!(snapshot.commits.contains("upstream"));
        r.run(&["remote", "set-url", "origin", "/does-not-exist/offline"]);
        let mut req = r.request(Strategy::Merge);
        req.cached = Some(head.clone());
        assert!(prepare(&r.0, req.clone()).is_err());
        req.cached = Some(tip.clone());
        let mut cached = prepare(&r.0, req).unwrap();
        cached.simulate().unwrap();
        cached.apply().unwrap();
        r.unchanged(&tip);
    }

    #[test]
    fn fast_forward_recovery_and_noop() {
        let r = Repo::new();
        r.run(&["config", "pull.ff", "only"]);
        assert_eq!(options(&r.0).unwrap().strategy, Strategy::Ff);
        assert!(branches(&r.0, "origin").unwrap().contains(&"topic".into()));
        let mut session = r.plan(Strategy::Ff);
        let head = session.request.head.clone();
        let plan = session.simulate().unwrap();
        assert_eq!(plan.incoming, 1);
        r.unchanged(&head);
        session.apply().unwrap();
        r.unchanged(&plan.tip);
        assert_eq!(r.plan(Strategy::Merge).simulate().unwrap().incoming, 0);
        assert!(session.apply().is_err());
        assert!(restore(&r.0, "main", &plan.tip, &plan.tip).is_err());
        restore(&r.0, "main", &plan.tip, &head).unwrap();
        r.unchanged(&head);
        assert!(options(&r.0).unwrap().restore.is_none());
        assert!(r
            .run(&["config", "--get-regexp", "^remote"])
            .contains("origin"));
    }

    #[test]
    fn rejects_changed_tips_dirty_checkout_and_ignored_collision() {
        let r = Repo::new();
        let mut session = r.plan(Strategy::Ff);
        session.simulate().unwrap();
        let head = session.request.head.clone();
        fs::write(std::path::Path::new(&r.0).join("local"), "mine").unwrap();
        assert!(session.apply().is_err());
        fs::remove_file(std::path::Path::new(&r.0).join("local")).unwrap();
        r.run(&["switch", "-q", "topic"]);
        r.commit("ignored", "from remote");
        r.run(&["switch", "-q", "main"]);
        assert!(session.apply().is_err());
        fs::write(
            std::path::Path::new(&r.0).join(".git/info/exclude"),
            "ignored\n",
        )
        .unwrap();
        let file = std::path::Path::new(&r.0).join("ignored");
        fs::write(&file, "keep").unwrap();
        let mut session = r.plan(Strategy::Merge);
        session.simulate().unwrap();
        assert!(session.apply().is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "keep");
        r.unchanged(&head);
    }

    #[test]
    fn merge_rebase_and_ff_only_divergence() {
        let r = Repo::new();
        r.commit("mine", "local");
        let head = r.run(&["rev-parse", "HEAD"]);
        assert!(r.plan(Strategy::Ff).simulate().unwrap().result.is_none());
        for strategy in [Strategy::Merge, Strategy::Rebase] {
            let mut session = r.plan(strategy);
            let preview = session.simulate().unwrap();
            r.unchanged(&head);
            session.apply().unwrap();
            let parents = r.run(&["show", "-s", "--format=%P", "HEAD"]);
            if strategy == Strategy::Merge {
                assert_eq!(parents, format!("{} {}", head, preview.tip));
            } else {
                assert_eq!(parents, preview.tip);
            }
            assert_eq!(r.run(&["show", "HEAD:mine"]), "local");
            restore(&r.0, "main", &r.run(&["rev-parse", "HEAD"]), &head).unwrap();
            r.unchanged(&head);
        }
    }

    #[test]
    fn merge_conflict_cancellation_retry_and_restore() {
        let r = Repo::new();
        r.commit("base", "local");
        let mut s = r.plan(Strategy::Merge);
        let plan = s.simulate().unwrap();
        assert_eq!(plan.files[0].ours, "local");
        assert!(s.apply().is_err());
        r.unchanged(&s.request.head);
        assert!(s.resume(vec![]).is_err());
        let _preview = s
            .resume(vec![FileResolution {
                path: "base".into(),
                side: None,
                content: "combined".into(),
            }])
            .unwrap();
        r.unchanged(&s.request.head);
        s.apply().unwrap();
        assert_eq!(r.run(&["show", "HEAD:base"]), "combined");
        restore(
            &r.0,
            "main",
            &r.run(&["rev-parse", "HEAD"]),
            &s.request.head,
        )
        .unwrap();
        r.unchanged(&s.request.head);
    }

    #[test]
    fn multiple_rebase_conflicts_leave_other_branches_intact() {
        let r = Repo::new();
        r.commit("base", "local1");
        r.run(&["branch", "also"]);
        let also = r.run(&["rev-parse", "also"]);
        r.commit("base", "local2");
        r.run(&["config", "rebase.updateRefs", "true"]);
        let mut s = r.plan(Strategy::Rebase);
        let one = s.simulate().unwrap();
        assert_eq!(one.files[0].ours, "upstream");
        assert_eq!(one.files[0].theirs, "local1");
        let resolve = |text: &str| {
            vec![FileResolution {
                path: "base".into(),
                side: None,
                content: text.into(),
            }]
        };
        let two = s.resume(resolve("picked1")).unwrap();
        assert_ne!(one.conflict_commit, two.conflict_commit);
        assert_eq!(two.files[0].theirs, "local2");
        r.unchanged(&s.request.head);
        let done = s.resume(resolve("picked2")).unwrap();
        assert!(done.result.is_some());
        s.apply().unwrap();
        assert_eq!(r.run(&["show", "HEAD:base"]), "picked2");
        assert_eq!(r.run(&["rev-parse", "also"]), also);
        restore(
            &r.0,
            "main",
            &r.run(&["rev-parse", "HEAD"]),
            &s.request.head,
        )
        .unwrap();
        r.unchanged(&s.request.head);
    }
}
