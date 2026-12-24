use crate::{
    git,
    merge::{clean, ready, WRITES},
    run_blocking,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
struct RedoEntry {
    oid: String,
    parent: String,
    title: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct UndoState {
    pub branch: String,
    pub can_undo: bool,
    pub undo_title: String,
    pub undo_count: usize,
    pub can_redo: bool,
    pub redo_title: String,
    pub redo_count: usize,
}

fn redo_store_path(p: &str) -> Result<PathBuf, String> {
    let dir = git(p, &["rev-parse", "--absolute-git-dir"])?;
    Ok(PathBuf::from(dir.trim_end_matches(['\r', '\n'])).join("gitcanvas-redo.txt"))
}

fn read_store(p: &str) -> HashMap<String, Vec<RedoEntry>> {
    let mut map: HashMap<String, Vec<RedoEntry>> = HashMap::new();
    let Ok(path) = redo_store_path(p) else {
        return map;
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return map;
    };
    for line in raw.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(4, '\t');
        if let (Some(branch), Some(oid), Some(parent), Some(title)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        {
            map.entry(branch.to_owned()).or_default().push(RedoEntry {
                oid: oid.to_owned(),
                parent: parent.to_owned(),
                title: title.to_owned(),
            });
        }
    }
    map
}

fn write_store(p: &str, store: &HashMap<String, Vec<RedoEntry>>) {
    if let Ok(path) = redo_store_path(p) {
        let mut out = String::new();
        for (branch, entries) in store {
            for e in entries {
                let clean_title = e.title.replace(['\t', '\r', '\n'], " ");
                out.push_str(&format!("{branch}\t{}\t{}\t{clean_title}\n", e.oid, e.parent));
            }
        }
        let _ = fs::write(path, out);
    }
}

fn unpushed_count(p: &str) -> usize {
    if let Ok(upstream) = git(
        p,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    ) {
        let u = upstream.trim();
        if !u.is_empty() {
            return git(p, &["rev-list", "--count", &format!("{u}..HEAD")])
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
        }
    }
    // No upstream yet: allow undoing any commit that has a parent (keep initial root commit)
    let total: usize = git(p, &["rev-list", "--count", "HEAD"])
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    total.saturating_sub(1)
}

fn valid_redo_stack(p: &str, head: &str, stack: &[RedoEntry]) -> Vec<RedoEntry> {
    // Walk from top of stack backwards: top entry's parent must equal current HEAD,
    // and each older entry's parent must equal the next entry's oid.
    let mut chain = Vec::new();
    let mut expected_parent = head.to_owned();
    for entry in stack.iter().rev() {
        if entry.parent == expected_parent
            && git(p, &["cat-file", "-e", &format!("{}^{{commit}}", entry.oid)]).is_ok()
        {
            expected_parent = entry.oid.clone();
            chain.push(entry.clone());
        } else {
            break;
        }
    }
    chain.reverse();
    chain
}

pub(crate) fn inspect_undo(p: &str) -> Result<UndoState, String> {
    let (branch, head) = ready(p)?;
    let has_parent = git(p, &["rev-parse", "--verify", "HEAD^"]).is_ok();
    let count = unpushed_count(p);
    let can_undo = has_parent && count > 0;
    let undo_title = if can_undo {
        git(p, &["show", "-s", "--format=%s", "HEAD", "--"])
            .unwrap_or_default()
            .trim()
            .to_owned()
    } else {
        String::new()
    };

    let store = read_store(p);
    let raw_stack = store.get(&branch).cloned().unwrap_or_default();
    let valid = valid_redo_stack(p, &head, &raw_stack);
    let can_redo = !valid.is_empty();
    let redo_title = valid.last().map(|e| e.title.clone()).unwrap_or_default();
    let redo_count = valid.len();

    Ok(UndoState {
        branch,
        can_undo,
        undo_title,
        undo_count: if can_undo { count } else { 0 },
        can_redo,
        redo_title,
        redo_count,
    })
}

pub(crate) fn run_undo(p: &str) -> Result<String, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let (branch, head) = clean(p)?;
    if unpushed_count(p) == 0 {
        return Err("没有可撤销的未推送提交（已推送到远端的提交不允许撤销）。".into());
    }
    let parent = git(p, &["rev-parse", "--verify", "HEAD^"])
        .map_err(|_| "当前已是初始提交，无法继续撤销。")?
        .trim()
        .to_owned();
    let title = git(p, &["show", "-s", "--format=%s", "HEAD", "--"])
        .unwrap_or_default()
        .trim()
        .to_owned();

    git(p, &["reset", "--hard", "HEAD^"])?;

    let mut store = read_store(p);
    let current_stack = store.get(&branch).cloned().unwrap_or_default();
    let mut valid = valid_redo_stack(p, &head, &current_stack);
    valid.push(RedoEntry {
        oid: head,
        parent,
        title: title.clone(),
    });
    store.insert(branch, valid);
    write_store(p, &store);

    Ok(format!("已撤销未推送提交：{title}"))
}

pub(crate) fn run_redo(p: &str) -> Result<String, String> {
    let _lock = WRITES.lock().map_err(|_| "操作队列异常")?;
    let (branch, head) = clean(p)?;
    let mut store = read_store(p);
    let raw_stack = store.get(&branch).cloned().unwrap_or_default();
    let mut valid = valid_redo_stack(p, &head, &raw_stack);
    let entry = valid
        .pop()
        .ok_or_else(|| "没有可恢复的已撤销提交。".to_owned())?;

    git(p, &["reset", "--hard", &entry.oid])?;

    if valid.is_empty() {
        store.remove(&branch);
    } else {
        store.insert(branch, valid);
    }
    write_store(p, &store);

    Ok(format!("已恢复提交：{}", entry.title))
}

#[tauri::command]
pub async fn undo_state(path: String) -> Result<UndoState, String> {
    run_blocking(move || inspect_undo(&path)).await
}

#[tauri::command]
pub async fn undo_commit(path: String) -> Result<String, String> {
    run_blocking(move || run_undo(&path)).await
}

#[tauri::command]
pub async fn redo_commit(path: String) -> Result<String, String> {
    run_blocking(move || run_redo(&path)).await
}
