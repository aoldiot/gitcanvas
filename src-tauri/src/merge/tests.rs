use super::*;
use std::fs;
struct Repo(String);
impl Drop for Repo {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Repo {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "gc-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&dir).unwrap();
        let r = Self(dir.to_str().unwrap().to_string());
        r.run(&["init", "-q", "-b", "main"]);
        for (key, value) in [
            ("user.email", "gitcanvas@example.org"),
            ("user.name", "Test"),
            ("commit.gpgSign", "false"),
            ("core.hooksPath", "/dev/null"),
        ] {
            r.run(&["config", key, value]);
        }
        r.commit("base", "old");
        r.run(&["checkout", "-qb", "feat/test"]);
        r.commit("base", "new");
        r
    }
    fn run(&self, args: &[&str]) -> String {
        git(&self.0, args).unwrap().trim().to_owned()
    }
    fn commit(&self, file: &str, text: &str) {
        fs::write(Path::new(&self.0).join(file), text).unwrap();
        self.run(&["add", file]);
        self.run(&["commit", "-qm", text]);
    }
    fn request(&self) -> Request {
        Request {
            path: self.0.clone(),
            source: "feat/test".into(),
            target: "main".into(),
            from: self.run(&["rev-parse", "feat/test"]),
            to: self.run(&["rev-parse", "main"]),
        }
    }
}
#[test]
fn switch_and_fast_forward() {
    let r = Repo::new();
    let q = r.request();
    let p = preview(&q).unwrap();
    assert_eq!(p.kind, "ff");
    assert_eq!(p.count, 1);
    assert!(p.files.contains("base"));
    assert_eq!(r.run(&["branch", "--show-current"]), "feat/test");
    execute(&q, &p).unwrap();
    assert_eq!(r.run(&["branch", "--show-current"]), "main");
    assert_eq!(r.request().to, q.from);
    let same = r.request();
    assert_eq!(preview(&same).unwrap().kind, "same");
}
#[test]
fn merge_or_block_conflict() {
    let r = Repo::new();
    r.run(&["checkout", "-q", "main"]);
    r.commit("other", "extra");
    let q = r.request();
    let p = preview(&q).unwrap();
    assert_eq!(p.kind, "merge");
    execute(&q, &p).unwrap();
    assert_eq!(
        r.run(&["show", "-s", "--format=%P", "HEAD"]),
        format!("{} {}", q.to, q.from)
    );
    assert_eq!(r.run(&["show", "HEAD:base"]), "new");
}
#[test]
fn blocks_conflict_dirty_and_stale() {
    let r = Repo::new();
    let before = r.request();
    let plan = preview(&before).unwrap();
    r.run(&["checkout", "-q", "main"]);
    assert!(execute(&before, &plan).is_err());
    r.commit("base", "different");
    assert!(preview(&before).is_err());
    let q = r.request();
    let p = preview(&q).unwrap();
    assert_eq!(p.kind, "conflict");
    assert!(p.files.contains("base"));
    assert!(execute(&q, &p).is_err());
    assert_eq!(r.request().to, q.to);
    fs::write(Path::new(&r.0).join("untracked"), "x").unwrap();
    assert!(preview(&q).unwrap_err().contains("工作区"));
}
#[test]
fn rejects_edits_between_preview_and_confirm() {
    let r = Repo::new();
    let q = r.request();
    let p = preview(&q).unwrap();
    fs::write(Path::new(&r.0).join("base"), "keep this").unwrap();
    assert!(execute(&q, &p).is_err());
    assert_eq!(r.run(&["branch", "--show-current"]), "feat/test");
    assert_eq!(
        fs::read_to_string(Path::new(&r.0).join("base")).unwrap(),
        "keep this"
    );
    assert_eq!(r.request().to, q.to);
}

use super::commit::{prepare, run_change, Action};
use crate::branches::{run as branch, BranchOp};

#[test]
fn pick_only_selected_commit_and_revert() {
    let r = Repo::new();
    r.commit("second", "content");
    let q = r.request();
    let p = prepare(&q, &q.from, Action::Pick).unwrap();
    assert_eq!(p.kind, "pick");
    assert!(p.files.contains("second") && !p.files.contains("base"));
    run_change(&q, &q.from, Action::Pick, &p).unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "old");
    assert_eq!(r.run(&["show", "HEAD:second"]), "content");
    let mut back = r.request();
    back.source = back.target.clone();
    back.from = back.to.clone();
    let p = prepare(&back, &back.to, Action::Revert).unwrap();
    run_change(&back, &back.to, Action::Revert, &p).unwrap();
    assert_eq!(
        r.run(&["rev-parse", "HEAD^{tree}"]),
        r.run(&["rev-parse", &format!("{}^{{tree}}", q.to)])
    );
}
#[test]
fn undo_merge_and_transfer_merge_commit() {
    let r = Repo::new();
    r.run(&["checkout", "-q", "main"]);
    r.commit("other", "keep");
    let q = r.request();
    execute(&q, &preview(&q).unwrap()).unwrap();
    let mut back = r.request();
    back.source = "main".into();
    back.from = back.to.clone();
    let merge = back.to.clone();
    let p = prepare(&back, &merge, Action::Revert).unwrap();
    run_change(&back, &merge, Action::Revert, &p).unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "old");
    assert_eq!(r.run(&["show", "HEAD:other"]), "keep");
    r.run(&["branch", "copy", &q.to]);
    let copy = Request {
        source: "main".into(),
        from: r.run(&["rev-parse", "main"]),
        target: "copy".into(),
        ..q
    };
    let p = prepare(&copy, &merge, Action::Pick).unwrap();
    run_change(&copy, &merge, Action::Pick, &p).unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "new");
}
#[test]
fn restore_before_ff_and_reject_stale() {
    let r = Repo::new();
    r.commit("two", "file");
    let q = r.request();
    execute(&q, &preview(&q).unwrap()).unwrap();
    let t = r.request();
    let p = prepare(&t, &q.to, Action::Restore).unwrap();
    run_change(&t, &q.to, Action::Restore, &p).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD^"]), q.from);
    assert_eq!(r.run(&["show", "HEAD:base"]), "old");
    assert!(run_change(&t, &q.to, Action::Restore, &p).is_err());
}
#[test]
fn pick_conflict_does_not_switch_or_mutate() {
    let r = Repo::new();
    r.run(&["checkout", "-q", "main"]);
    r.commit("base", "mine");
    r.run(&["checkout", "-q", "feat/test"]);
    let q = r.request();
    let p = prepare(&q, &q.from, Action::Pick).unwrap();
    assert_eq!(p.kind, "conflict");
    assert!(run_change(&q, &q.from, Action::Pick, &p).is_err());
    assert_eq!(r.run(&["rev-parse", "HEAD"]), q.from);
}
#[test]
fn branch_lifecycle() {
    let r = Repo::new();
    let q = r.request();
    let edit = |op, name: &str, id: &str, new: &str| branch(&r.0, op, name, id, new, &q.to);
    assert!(edit(BranchOp::Create, "main", &q.to, "--bad").is_err());
    edit(BranchOp::Create, "main", &q.to, "test").unwrap();
    edit(BranchOp::Rename, "test", &q.to, "new-name").unwrap();
    edit(BranchOp::Switch, "new-name", &q.to, "").unwrap();
    assert!(edit(BranchOp::Delete, "new-name", &q.to, "").is_err());
    assert!(edit(BranchOp::Delete, "feat/test", &q.from, "").is_err());
    edit(BranchOp::Switch, "main", &q.to, "").unwrap();
    edit(BranchOp::Delete, "new-name", &q.to, "").unwrap();
    assert!(r.run(&["branch", "--list", "new-name"]).is_empty());
}
#[test]
fn stage_exact_files_and_commit() {
    use crate::work::{inspect, update, Op};
    let r = Repo::new();
    let name = "a[0] 空格";
    for f in [name, "a0 空格"] {
        fs::write(Path::new(&r.0).join(f), "file").unwrap();
    }
    let before = inspect(&r.0).unwrap();
    update(&r.0, &before, Op::Stage, name).unwrap();
    assert!(update(&r.0, &before, Op::Commit, "stale").is_err());
    let staged = inspect(&r.0).unwrap();
    assert!(staged.files.contains("?? a0 空格"));
    update(&r.0, &staged, Op::Unstage, name).unwrap();
    assert_eq!(before, inspect(&r.0).unwrap());
    update(&r.0, &before, Op::Stage, name).unwrap();
    update(&r.0, &staged, Op::Commit, "selected only").unwrap();
    assert_eq!(r.run(&["show", "-s", "--format=%s"]), "selected only");
    assert!(inspect(&r.0).unwrap().files.contains("?? a0 空格"));
}
#[test]
fn branch_compare_and_diff() {
    use crate::branches::{compare_all, diff_pair};
    let r = Repo::new();
    r.commit("extra.txt", "feat-2");
    r.run(&["checkout", "-q", "main"]);
    r.commit("main.txt", "main-only");
    let statuses = compare_all(&r.0, "main").unwrap();
    let main = statuses.iter().find(|s| s.name == "main").unwrap();
    let feat = statuses.iter().find(|s| s.name == "feat/test").unwrap();
    assert_eq!((main.ahead, main.behind), (0, 0));
    assert_eq!((feat.ahead, feat.behind), (2, 1));
    let diff = diff_pair(&r.0, "main", "feat/test").unwrap();
    assert_eq!((diff.ahead, diff.behind), (2, 1));
    assert!(diff.extra.contains("feat-2"));
    assert!(diff.missing.contains("main-only"));
}
#[test]
fn worktree_diff_discard_and_stash() {
    use crate::work::{diff_file, inspect, update, Op};
    let r = Repo::new();
    fs::write(Path::new(&r.0).join("base"), "modified-line\n").unwrap();
    fs::write(Path::new(&r.0).join("new.txt"), "hello\n").unwrap();
    let d1 = diff_file(&r.0, "base", false, false).unwrap();
    assert!(d1.contains("+modified-line"));
    let d2 = diff_file(&r.0, "new.txt", false, true).unwrap();
    assert!(d2.contains("+hello"));
    let s1 = inspect(&r.0).unwrap();
    update(&r.0, &s1, Op::StageAll, "").unwrap();
    let s2 = inspect(&r.0).unwrap();
    assert!(s2.files.contains("A  new.txt"));
    update(&r.0, &s2, Op::UnstageAll, "").unwrap();
    let s3 = inspect(&r.0).unwrap();
    update(&r.0, &s3, Op::Discard, "new.txt").unwrap();
    assert!(!Path::new(&r.0).join("new.txt").exists());
    let s4 = inspect(&r.0).unwrap();
    update(&r.0, &s4, Op::Stash, "wip").unwrap();
    let s5 = inspect(&r.0).unwrap();
    assert!(s5.files.is_empty());
    assert_eq!(s5.stashes, 1);
    update(&r.0, &s5, Op::StashPop, "").unwrap();
    assert!(inspect(&r.0).unwrap().files.contains("M base"));
}
#[test]
fn remote_push_fetch_checkout_and_delete() {
    use crate::remote::{inspect_remotes, run_remote, RemoteOp};
    let r = Repo::new();
    let bare = Repo(
        std::env::temp_dir()
            .join(format!(
                "gc-bare-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            ))
            .to_str()
            .unwrap()
            .to_string(),
    );
    fs::create_dir(&bare.0).unwrap();
    git(&bare.0, &["init", "--bare", "-q"]).unwrap();
    r.run(&["remote", "add", "origin", &bare.0]);
    run_remote(&r.0, RemoteOp::Push, "origin", "main", "").unwrap();
    run_remote(&r.0, RemoteOp::Push, "origin", "feat/test", "").unwrap();
    run_remote(&r.0, RemoteOp::Fetch, "origin", "", "").unwrap();
    let info = inspect_remotes(&r.0).unwrap();
    assert_eq!(info.remotes.len(), 1);
    assert!(info.branches.iter().any(|b| b.full == "origin/main"));
    assert!(info.branches.iter().any(|b| b.full == "origin/feat/test"));
    run_remote(&r.0, RemoteOp::Checkout, "origin", "main", "local-main").unwrap();
    assert_eq!(r.run(&["symbolic-ref", "--short", "HEAD"]), "local-main");
    run_remote(&r.0, RemoteOp::Delete, "origin", "feat/test", "").unwrap();
    run_remote(&r.0, RemoteOp::Fetch, "origin", "", "").unwrap();
    let after = inspect_remotes(&r.0).unwrap();
    assert!(!after.branches.iter().any(|b| b.full == "origin/feat/test"));
}
#[test]
fn conflict_three_way_inspect_and_resolve() {
    use crate::conflict::{apply_resolutions, inspect_conflicts, ConflictRequest, FileResolution};
    let r = Repo::new();
    r.run(&["checkout", "-q", "main"]);
    r.commit("base", "main-side\n");
    let q = r.request();
    let req = ConflictRequest {
        path: r.0.clone(),
        source: "feat/test".into(),
        target: "main".into(),
        from: q.from.clone(),
        to: q.to.clone(),
        id: Some(q.from.clone()),
        action: Some(Action::Pick),
    };
    let files = inspect_conflicts(&req).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "base");
    assert!(files[0].ours.contains("main-side"));
    assert!(files[0].theirs.contains("new"));
    assert!(files[0].merged.contains("<<<<<<<"));
    apply_resolutions(
        &req,
        &[FileResolution {
            path: "base".into(),
            content: "main-side\nnew\n".into(),
        }],
    )
    .unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "main-side\nnew");
}
#[test]
fn batch_pick_multiple_commits_in_order() {
    use crate::merge::commit::run_batch_pick;
    let r = Repo::new();
    r.commit("a.txt", "one");
    let c1 = r.run(&["rev-parse", "HEAD"]);
    r.commit("b.txt", "two");
    let c2 = r.run(&["rev-parse", "HEAD"]);
    let q = r.request();
    let count = run_batch_pick(&q, &[c1, c2]).unwrap();
    assert_eq!(count, 2);
    assert_eq!(r.run(&["symbolic-ref", "--short", "HEAD"]), "main");
    assert_eq!(r.run(&["show", "HEAD:a.txt"]), "one");
    assert_eq!(r.run(&["show", "HEAD:b.txt"]), "two");
}
