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
fn file_changes_ignore_whitespace_and_track_renames() {
    use crate::branches::content::changes;
    let r = Repo::new();
    let start = r.run(&["rev-parse", "HEAD"]);
    r.commit("base", "n e w");
    let spaced = r.run(&["rev-parse", "HEAD"]);
    let files = changes(&r.0, &start, &spaced, false).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].added, files[0].removed), (Some(1), Some(1)));
    assert!(changes(&r.0, &start, &spaced, true).unwrap().is_empty());
    r.run(&["mv", "base", "新 文件"]);
    r.run(&["commit", "-qm", "rename"]);
    let renamed = r.run(&["rev-parse", "HEAD"]);
    let files = changes(&r.0, &spaced, &renamed, false).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].added, files[0].removed), (Some(0), Some(0)));
    assert!(changes(&r.0, &renamed, &renamed, false).unwrap().is_empty());
    assert!(changes(&r.0, "--all", &renamed, false).is_err());
}

#[test]
fn branch_compare_and_diff() {
    use crate::branches::{compare_ids, diff_pair};
    let r = Repo::new();
    r.commit("extra.txt", "feat-2");
    r.run(&["checkout", "-q", "main"]);
    r.commit("main.txt", "main-only");
    let main = r.run(&["rev-parse", "main"]);
    let feat = r.run(&["rev-parse", "feat/test"]);
    assert_eq!(compare_ids(&r.0, &main, &main).unwrap(), (0, 0));
    assert_eq!(compare_ids(&r.0, &main, &feat).unwrap(), (2, 1));
    assert!(compare_ids(&r.0, &main, "--all").is_err());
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
    let token = crate::work::fingerprint(&r.0, "new.txt").unwrap();
    fs::write(Path::new(&r.0).join("new.txt"), "other").unwrap();
    assert!(crate::work::update_checked(&r.0, &s3, Op::Discard, "new.txt", Some(&token)).is_err());
    assert_eq!(
        fs::read_to_string(Path::new(&r.0).join("new.txt")).unwrap(),
        "other"
    );
    let token = crate::work::fingerprint(&r.0, "new.txt").unwrap();
    crate::work::update_checked(&r.0, &s3, Op::Discard, "new.txt", Some(&token)).unwrap();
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
    for name in ["main", "feat/test"] {
        r.run(&["checkout", "-q", name]);
        let options = crate::remote::targets(&r.0).unwrap();
        crate::remote::push(&r.0, &options[0]).unwrap();
    }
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
            side: None,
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
#[test]
fn undo_and_redo_only_unpushed_commits() {
    use crate::undo::{inspect_undo, run_redo, run_undo};
    let r = Repo::new();
    let bare = Repo(
        std::env::temp_dir()
            .join(format!(
                "gc-undo-bare-{}-{:?}",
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
    r.run(&["checkout", "-q", "main"]);
    r.run(&["push", "-u", "origin", "main"]);

    // Already pushed -> cannot undo
    let st0 = inspect_undo(&r.0).unwrap();
    assert!(!st0.can_undo);
    assert!(!st0.can_redo);
    assert!(run_undo(&r.0).is_err());

    // Make 2 unpushed commits -> undo both -> cannot undo pushed commit -> redo both!
    r.commit("u1.txt", "unpushed-1");
    let oid1 = r.run(&["rev-parse", "HEAD"]);
    r.commit("u2.txt", "unpushed-2");
    let oid2 = r.run(&["rev-parse", "HEAD"]);

    let st1 = inspect_undo(&r.0).unwrap();
    assert!(st1.can_undo);
    assert_eq!(st1.undo_count, 2);

    run_undo(&r.0).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD"]), oid1);
    run_undo(&r.0).unwrap();
    assert!(!inspect_undo(&r.0).unwrap().can_undo);
    assert!(run_undo(&r.0).is_err());

    // Redo both commits in exact order
    let st_redo = inspect_undo(&r.0).unwrap();
    assert!(st_redo.can_redo);
    assert_eq!(st_redo.redo_count, 2);
    run_redo(&r.0).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD"]), oid1);
    run_redo(&r.0).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD"]), oid2);
    assert!(!inspect_undo(&r.0).unwrap().can_redo);
}

#[test]
fn discard_requires_the_previewed_bytes() {
    use crate::work::{fingerprint, inspect, update_checked, Op};
    let r = Repo::new();
    let file = Path::new(&r.0).join("base");
    fs::write(&file, "edit1").unwrap();
    let snapshot = inspect(&r.0).unwrap();
    let token = fingerprint(&r.0, "base").unwrap();
    fs::write(&file, "edit2").unwrap();
    assert_eq!(snapshot, inspect(&r.0).unwrap());
    for stale in [None, Some(token.as_str())] {
        assert!(update_checked(&r.0, &snapshot, Op::Discard, "base", stale).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"edit2");
    }
    let fresh = fingerprint(&r.0, "base").unwrap();
    update_checked(&r.0, &snapshot, Op::Discard, "base", Some(&fresh)).unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"new");
}

#[test]
fn push_respects_configuration_and_preserves_upstream() {
    use crate::remote::{preview_push, push, targets};
    let r = Repo::new();
    for name in ["backup", "origin"] {
        let dir = Path::new(&r.0).join(".git").join(name);
        r.run(&["init", "--bare", "-q", dir.to_str().unwrap()]);
        r.run(&["remote", "add", name, dir.to_str().unwrap()]);
    }
    let options = targets(&r.0).unwrap();
    assert_eq!(options.len(), 2);
    assert!(options.iter().all(|target| target.ahead.is_none()));
    push(&r.0, &options[1]).unwrap();
    assert_eq!(
        r.run(&["rev-parse", "--abbrev-ref", "@{u}"]),
        "origin/feat/test"
    );
    let old = targets(&r.0).unwrap();
    assert_eq!(old.len(), 1);
    assert_eq!(old[0].ahead, Some(0));
    let backup = r.run(&["remote", "get-url", "backup"]);
    r.run(&["remote", "set-url", "--push", "origin", &backup]);
    assert!(push(&r.0, &old[0]).is_err());
    r.run(&["config", "--unset", "remote.origin.pushurl"]);
    r.run(&["config", "remote.pushDefault", "backup"]);
    assert!(push(&r.0, &old[0]).is_err());
    assert!(preview_push(&r.0, &old[0]).is_err());
    let preview = preview_push(&r.0, &targets(&r.0).unwrap()[0]).unwrap();
    assert!(preview.base_oid.is_empty());
    assert!(!preview.commits.is_empty());
    push(&r.0, &targets(&r.0).unwrap()[0]).unwrap();
    assert_eq!(
        r.run(&["rev-parse", "backup/feat/test"]),
        r.run(&["rev-parse", "HEAD"])
    );
    assert_eq!(
        r.run(&["rev-parse", "--abbrev-ref", "@{u}"]),
        "origin/feat/test"
    );
    r.run(&["config", "branch.feat/test.pushRemote", "origin"]);
    r.commit("other", "next");
    assert_eq!(targets(&r.0).unwrap()[0].ahead, Some(1));
    let preview = preview_push(&r.0, &targets(&r.0).unwrap()[0]).unwrap();
    assert_eq!(preview.base_oid, r.run(&["rev-parse", "origin/feat/test"]));
    assert_eq!(preview.commits.lines().count(), 1);
    push(&r.0, &targets(&r.0).unwrap()[0]).unwrap();
    assert_ne!(
        r.run(&["rev-parse", "backup/feat/test"]),
        r.run(&["rev-parse", "origin/feat/test"])
    );
}

use crate::conflict::{apply_resolutions, inspect_conflicts, ConflictRequest, FileResolution};

fn conflicted(r: &Repo) -> ConflictRequest {
    r.run(&["checkout", "-q", "main"]);
    r.commit("base", "ours");
    let q = r.request();
    ConflictRequest {
        path: q.path,
        source: q.source,
        target: q.target,
        from: q.from,
        to: q.to,
        id: None,
        action: None,
    }
}

fn resolution(path: &str) -> FileResolution {
    FileResolution {
        path: path.into(),
        side: None,
        content: "approved".into(),
    }
}

#[test]
fn exact_conflict_set_and_merge_parents() {
    let r = Repo::new();
    let req = conflicted(&r);
    for bad in [
        vec![],
        vec![resolution("base"), resolution("base")],
        vec![resolution("not-conflicted")],
        vec![resolution("../outside")],
    ] {
        assert!(apply_resolutions(&req, &bad).is_err());
        assert_eq!(r.run(&["rev-parse", "HEAD"]), req.to);
        clean(&r.0).unwrap();
    }
    apply_resolutions(&req, &[resolution("base")]).unwrap();
    assert_eq!(
        r.run(&["show", "-s", "--format=%P"]),
        format!("{} {}", req.to, req.from)
    );
    assert_eq!(r.run(&["show", "HEAD:base"]), "approved");
}

#[test]
fn binary_and_non_utf8_require_explicit_side() {
    for bytes in [b"a\0b".as_slice(), b"a\xffb"] {
        let r = Repo::new();
        fs::write(Path::new(&r.0).join("base"), bytes).unwrap();
        r.run(&["commit", "-qam", "binary"]);
        let req = conflicted(&r);
        assert!(inspect_conflicts(&req).unwrap()[0].choose_side);
        assert!(apply_resolutions(&req, &[resolution("base")]).is_err());
        assert_eq!(r.run(&["show", "HEAD:base"]), "ours");
        let mut res = resolution("base");
        res.side = Some("theirs".into());
        apply_resolutions(&req, &[res]).unwrap();
        assert_eq!(fs::read(Path::new(&r.0).join("base")).unwrap(), bytes);
    }
}

#[cfg(unix)]
#[test]
fn failed_pick_hook_leaves_original_worktree_clean() {
    use std::os::unix::fs::PermissionsExt;
    let r = Repo::new();
    let mut req = conflicted(&r);
    req.action = Some(Action::Pick);
    req.id = Some(req.from.clone());
    r.run(&["checkout", "-q", "feat/test"]);
    let hooks = Path::new(&r.0).join(".git/hooks");
    fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(&hook, "#!/bin/sh\necho test-reject >&2\nexit 1\n").unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    r.run(&["config", "core.hooksPath", hooks.to_str().unwrap()]);
    assert!(apply_resolutions(&req, &[resolution("base")])
        .unwrap_err()
        .contains("test-reject"));
    assert_eq!(clean(&r.0).unwrap(), (req.source.clone(), req.from.clone()));
    assert_eq!(r.run(&["rev-parse", "main"]), req.to);
    assert_eq!(r.run(&["worktree", "list"]).lines().count(), 1);
    r.run(&["config", "core.hooksPath", "/dev/null"]);
    apply_resolutions(&req, &[resolution("base")]).unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "approved");
}

#[test]
fn conflict_revert_keeps_an_intentionally_empty_file() {
    let r = Repo::new();
    let id = r.run(&["rev-parse", "HEAD"]);
    r.commit("base", "later");
    let head = r.run(&["rev-parse", "HEAD"]);
    let req = ConflictRequest {
        path: r.0.clone(),
        source: "feat/test".into(),
        target: "feat/test".into(),
        from: head.clone(),
        to: head.clone(),
        id: Some(id),
        action: Some(Action::Revert),
    };
    let files = inspect_conflicts(&req).unwrap();
    assert!(!files[0].choose_side);
    assert_eq!(files[0].theirs, "old");
    let mut res = resolution("base");
    res.content.clear();
    apply_resolutions(&req, &[res]).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD^"]), head);
    assert_eq!(r.run(&["cat-file", "-s", "HEAD:base"]), "0");
    assert!(Path::new(&r.0).join("base").is_file());
}

#[test]
fn conflict_rejects_invalid_commit_before_checkout() {
    let r = Repo::new();
    let mut req = conflicted(&r);
    req.id = Some("invalid".into());
    req.action = Some(Action::Pick);
    assert!(inspect_conflicts(&req).is_err());
    assert!(apply_resolutions(&req, &[resolution("base")]).is_err());
    assert_eq!(clean(&r.0).unwrap(), (req.target, req.to));
    assert_eq!(r.run(&["worktree", "list"]).lines().count(), 1);
}

#[test]
fn partial_batch_preserves_success_and_stops_at_conflict() {
    use crate::merge::commit::run_batch_pick;
    let r = Repo::new();
    r.commit("first", "one");
    let first = r.run(&["rev-parse", "HEAD"]);
    r.commit("base", "theirs");
    let failed = r.run(&["rev-parse", "HEAD"]);
    r.commit("third", "three");
    let last = r.run(&["rev-parse", "HEAD"]);
    r.run(&["checkout", "-q", "main"]);
    r.commit("base", "ours");
    let q = r.request();
    assert!(run_batch_pick(&q, &[first.clone(), first.clone()]).is_err());
    assert_eq!(r.run(&["rev-parse", "HEAD"]), q.to);
    let ids = [first, failed.clone(), last];
    let err = run_batch_pick(&q, &ids).unwrap_err();
    let (offset, tip) = err.resume.unwrap();
    assert_eq!(offset, 1);
    assert_eq!(tip, r.run(&["rev-parse", "HEAD"]));
    let err = err.message;
    assert!(
        err.contains("已成功 1 条")
            && err.contains(&failed[..8])
            && err.contains("后续 1 条未执行"),
        "{err}"
    );
    assert_eq!(r.run(&["show", "HEAD:first"]), "one");
    assert_eq!(r.run(&["show", "HEAD:base"]), "ours");
    assert!(!Path::new(&r.0).join("third").exists());
    assert_eq!(r.run(&["rev-parse", "HEAD^"]), q.to);
    assert!(run_batch_pick(&q, &ids).is_err());
    let mut retry = q.clone();
    retry.to = tip.clone();
    let again = run_batch_pick(&retry, &ids[offset..]).unwrap_err();
    assert_eq!(again.resume, Some((0, tip.clone())));
    assert_eq!(r.run(&["rev-parse", "HEAD"]), tip);
    assert_eq!(clean(&r.0).unwrap().0, "main");
}

#[test]
fn patch_ids_use_content_not_titles() {
    let r = Repo::new();
    r.commit("first", "修");
    let first = r.run(&["rev-parse", "HEAD"]);
    r.run(&["checkout", "-q", "main"]);
    r.commit("other", "修");
    let other = r.run(&["rev-parse", "HEAD"]);
    r.run(&["cherry-pick", &first]);
    let copy = r.run(&["rev-parse", "HEAD"]);
    let ids = [first.clone(), other.clone(), copy.clone()];
    let map = crate::patch_map(&r.0, &ids).unwrap();
    assert_ne!(first, copy);
    assert_eq!(map[&first], map[&copy]);
    assert_ne!(map[&first], map[&other]);
}

#[test]
fn large_untracked_preview_is_bounded() {
    let r = Repo::new();
    let path = Path::new(&r.0).join("large");
    let mut text = "a".repeat(65535);
    text.push('中');
    fs::write(&path, text).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_len(1 << 30)
        .unwrap();
    let preview = crate::work::diff_file(&r.0, "large", false, true).unwrap();
    assert!(preview.contains("已截断") && !preview.contains('�'));
    assert!(preview.len() < 65700);
}

#[test]
fn partial_stage_read_only_status_and_external_edits() {
    use crate::work::{diff_file, inspect, update, Op};
    let r = Repo::new();
    let root = Path::new(&r.0);
    let file = root.join("base");
    let stage = |text: &str| {
        fs::write(&file, text).unwrap();
        r.run(&["add", "base"]);
    };
    stage("first\n");
    fs::write(&file, "second\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let expected = inspect(&r.0).unwrap();
    assert!(expected.files.contains("MM base"));
    assert_eq!(index, fs::read(root.join(".git/index")).unwrap());
    assert!(diff_file(&r.0, "base", true, false)
        .unwrap()
        .contains("+first"));
    assert!(diff_file(&r.0, "base", false, false)
        .unwrap()
        .contains("+second"));
    stage("external\n");
    fs::write(&file, "second\n").unwrap();
    assert!(update(&r.0, &expected, Op::Commit, "stale").is_err());
    update(&r.0, &inspect(&r.0).unwrap(), Op::Unstage, "base").unwrap();
    assert_eq!(fs::read_to_string(&file).unwrap(), "second\n");
    stage("first\n");
    fs::write(&file, "second\n").unwrap();
    update(&r.0, &inspect(&r.0).unwrap(), Op::Commit, "index only").unwrap();
    assert_eq!(r.run(&["show", "HEAD:base"]), "first");
    assert_eq!(fs::read_to_string(&file).unwrap(), "second\n");
    fs::rename(&file, root.join("renamed")).unwrap();
    let changes = inspect(&r.0).unwrap().files;
    assert!(changes.contains(" D base") && changes.contains("?? renamed"));
    assert!(diff_file(&r.0, "renamed", false, true)
        .unwrap()
        .contains("@@ -0,0 +1,1 @@"));
}

#[test]
#[ignore = "manual status benchmark"]
fn status_benchmark() {
    let r = Repo::new();
    let mut last = 0;
    for count in [100, 500, 1000] {
        for i in last..count {
            fs::write(Path::new(&r.0).join(format!("new-{i}")), "value").unwrap();
        }
        let start = std::time::Instant::now();
        for _ in 0..5 {
            let snap = crate::work::inspect(&r.0).unwrap();
            assert_eq!(snap.files.split_terminator('\0').count(), count);
        }
        println!("{count} files {:?} average", start.elapsed() / 5);
        last = count;
    }
}

#[test]
fn cherry_pick_equal_trees_different_history_and_remote() {
    let r = Repo::new();
    let original = r.request().from;
    let ancestor = r.run(&["rev-parse", "main"]);
    r.run(&["checkout", "-q", "main"]);
    r.run(&["cherry-pick", "-x", &original]);
    let req = r.request();
    assert_ne!(req.from, req.to);
    let diff = crate::branches::diff_pair(&r.0, "main", "feat/test").unwrap();
    assert_eq!((diff.ahead, diff.behind, diff.files), (1, 1, 0));
    assert_eq!(
        diff.equivalent.unwrap(),
        vec![req.from.clone(), req.to.clone()]
    );
    assert!(diff.extra.starts_with(&req.from) && diff.missing.starts_with(&req.to));
    let plan = preview(&req).unwrap();
    assert_eq!(
        (plan.kind.as_str(), plan.count, plan.files.as_str()),
        ("merge", 1, "")
    );
    assert_eq!(plan.tree, r.run(&["rev-parse", "HEAD^{tree}"]));
    let checks = commit::check_picks(&req, &[ancestor, original]).unwrap();
    assert!(checks[0].ancestor);
    assert_eq!(checks[1].equivalent.as_ref(), Some(&req.to));
    let remote = crate::remote::delta(&r.0, &req.to, &req.from, 0, 60).unwrap();
    assert_eq!((remote.incoming, remote.outgoing), (1, 1));
    assert!(remote.commits.starts_with(&req.from));
    assert_eq!(r.run(&["rev-parse", "HEAD"]), req.to);
    execute(&req, &plan).unwrap();
    assert_eq!(r.run(&["rev-parse", "HEAD^{tree}"]), plan.tree);
    assert_eq!(
        r.run(&["rev-list", "--count", &format!("{}..HEAD", req.to)]),
        "2"
    );
}

#[test]
fn preview_preserves_target_only_changes_and_reports_conflicts() {
    let r = Repo::new();
    r.run(&["checkout", "-q", "main"]);
    r.commit("target-only", "keep");
    let plan = preview(&r.request()).unwrap();
    assert_eq!(plan.files.trim(), "M\tbase");
    assert_eq!(
        r.run(&["show", &format!("{}:target-only", plan.tree)]),
        "keep"
    );
    let diff = crate::branches::diff_pair(&r.0, "main", "feat/test").unwrap();
    assert_eq!(diff.files, 2);
    r.commit("base", "conflicting");
    let plan = preview(&r.request()).unwrap();
    assert_eq!(
        (plan.kind.as_str(), plan.count, plan.files.as_str()),
        ("conflict", 1, "base")
    );
    assert!(plan.tree.is_empty());
    assert_eq!(r.run(&["status", "--porcelain"]), "");
}

#[test]
fn batch_checks_beyond_canvas_and_rejects_stale_target() {
    let r = Repo::new();
    let id = r.request().from;
    r.run(&["checkout", "-q", "main"]);
    r.run(&["cherry-pick", "-x", &id]);
    let copy = r.request().to;
    let tree = r.run(&["rev-parse", "HEAD^{tree}"]);
    let mut tip = copy.clone();
    for i in 0..125 {
        tip = r.run(&["commit-tree", &tree, "-p", &tip, "-m", &i.to_string()]);
    }
    r.run(&["update-ref", "refs/heads/main", &tip, &copy]);
    let req = r.request();
    let reverse = crate::branches::diff_pair(&r.0, "feat/test", "main").unwrap();
    assert_eq!(
        (reverse.ahead, reverse.behind, reverse.extra.lines().count()),
        (126, 1, 40)
    );
    let checks = commit::check_picks(&req, &[id.clone(), id.clone()]).unwrap();
    assert_eq!(checks[0].equivalent.as_ref(), Some(&copy));
    assert!(checks[1].repeated);
    r.commit("another", "change");
    assert!(commit::check_picks(&req, &[id]).is_err());
}

#[test]
fn update_checked_branches_only() {
    use crate::update::{update, Target};
    let r = Repo::new();
    let old = r.run(&["rev-parse", "main"]);
    let new = r.run(&["rev-parse", "HEAD"]);
    r.run(&["remote", "add", "origin", &r.0]);
    r.run(&["branch", "server", &new]);
    r.run(&["switch", "main"]);
    for name in ["ver", "other", "gone", "linked"] {
        r.run(&["branch", name]);
    }
    for name in ["main", "ver", "other", "gone", "linked"] {
        r.run(&["config", &format!("branch.{name}.remote"), "origin"]);
        r.run(&[
            "config",
            &format!("branch.{name}.merge"),
            if name == "gone" {
                "refs/heads/gone-remote"
            } else {
                "refs/heads/server"
            },
        ]);
    }
    r.run(&["worktree", "add", "-q", "linked-tree", "linked"]);
    let target = |name: &str| Target {
        name: name.into(),
        head: name == "main",
        oid: old.clone(),
        upstream: if name == "gone" {
            "origin/gone-remote"
        } else {
            "origin/server"
        }
        .into(),
    };
    fs::write(Path::new(&r.0).join("base"), "dirty").unwrap();
    let result = update(
        &r.0,
        vec![
            target("main"),
            target("ver"),
            target("gone"),
            target("linked"),
        ],
    )
    .unwrap();
    assert!(result[0].contains("工作区"), "{result:?}");
    assert!(result[1].contains("已更新"), "{result:?}");
    assert!(result[2].contains("获取失败"));
    assert!(result[3].contains("工作树"));
    assert_eq!(r.run(&["rev-parse", "ver"]), new);
    assert_eq!(r.run(&["rev-parse", "HEAD"]), old);
    assert_eq!(r.run(&["rev-parse", "other"]), old);
    assert_eq!(r.run(&["branch", "--show-current"]), "main");
    assert_eq!(
        fs::read_to_string(Path::new(&r.0).join("base")).unwrap(),
        "dirty"
    );
    r.run(&["restore", "base"]);
    r.run(&["worktree", "remove", "linked-tree"]);
    let result = update(&r.0, vec![target("main"), target("linked")]).unwrap();
    assert!(result.iter().all(|m| m.contains("已更新")), "{result:?}");
    assert_eq!(r.run(&["rev-parse", "HEAD"]), new);
    assert_eq!(
        fs::read_to_string(Path::new(&r.0).join("base")).unwrap(),
        "new"
    );
    r.run(&["switch", "other"]);
    r.commit("local", "local");
    let local = r.run(&["rev-parse", "HEAD"]);
    let result = update(
        &r.0,
        vec![Target {
            head: true,
            oid: local.clone(),
            ..target("other")
        }],
    )
    .unwrap();
    assert!(result[0].contains("分叉"), "{result:?}");
    assert_eq!(r.run(&["rev-parse", "HEAD"]), local);
}

#[test]
fn history_adjacent_partial_cumulative_revert_repeat() {
    let r = Repo::new();
    let head = || r.run(&["rev-parse", "HEAD"]);
    r.commit("f", "a=1\nb=1\n");
    let base = head();
    r.commit("f", "a=2\nb=1\n");
    let one = head();
    r.run(&["checkout", "-qb", "both", &base]);
    r.commit("f", "a=2\nb=2\n");
    let both = head();
    let check = |source: &String, ids: &[String]| {
        crate::branches::history::inspect(&r.0, std::slice::from_ref(source), ids, &ids[0]).unwrap()
    };
    let hit = check(&one, std::slice::from_ref(&both));
    assert!(hit[0].full && hit[0].current);
    assert!(!check(&both, std::slice::from_ref(&one))[0].full);
    r.commit("f", "a=1\nb=1\n");
    let undo = head();
    let hit = check(&one, &[undo.clone(), both.clone()]);
    assert!(hit[0].full && !hit[0].current);
    assert_eq!(hit[0].commits, [both.clone()]);
    r.commit("f", "a=2\nb=2\n");
    let again = head();
    r.commit("other", "unrelated");
    let hit = check(&one, &[head(), again.clone(), undo, both.clone()]);
    assert_eq!(hit[0].commits, [again]);
    r.run(&["checkout", "-q", "feat/test"]);
    r.commit("f", "a=2\nb=2\n");
    let second = head();
    let hit = check(&both, &[second.clone(), one.clone()]);
    assert!(hit[0].full);
    assert_eq!(hit[0].commits, [second, one.clone()]);
    r.commit("f", "a=9\nb=9\n");
    assert!(check(&one, &[head()]).is_empty());
}

#[test]
#[ignore = "requires GitCanvas local A/B example refs"]
fn history_canvas_examples() {
    let path = ".";
    for (src, dest) in [
        ("a5d0cc7", "8cfde6a"),
        ("39be734", "533f0ad"),
        ("ba0f6ef", "71ded21"),
    ] {
        let resolve = |id: &str| git(path, &["rev-parse", id]).unwrap().trim().to_string();
        for (source, branch, expected, full) in [(src, "B", dest, true), (dest, "A", src, false)] {
            let history: Vec<_> = git(path, &["rev-list", "-15", branch])
                .unwrap()
                .lines()
                .map(String::from)
                .collect();
            let hits =
                crate::branches::history::inspect(path, &[resolve(source)], &history, &history[0])
                    .unwrap();
            println!("{source} -> {branch} {hits:?}");
            assert_eq!(hits[0].full, full);
            assert_eq!(hits[0].commits, [resolve(expected)]);
        }
    }
}
