// Canvas evidence only. A historical match must never block a cherry-pick.
use super::{detect_applied_pairs, run_blocking, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, LazyLock, Mutex},
};

#[derive(Default)]
struct Delta {
    parent: String,
    // (file, original position and edit) -> blob transition or original blob
    edits: HashMap<(Arc<str>, String), Arc<str>>,
}

fn parse_file(delta: &mut Delta, file: &str) {
    let mut hunks = file.split("\n@@ -");
    let header = hunks.next().unwrap();
    let name: Arc<str> = header.lines().next().unwrap_or_default().into();
    let index = header
        .lines()
        .find_map(|s| s.strip_prefix("index "))
        .unwrap_or("");
    let old_blob: Arc<str> = index.split("..").next().unwrap_or("").into();
    let before = delta.edits.len();
    for hunk in hunks {
        let Some((range, body)) = hunk.split_once('\n') else {
            continue;
        };
        let Some(start) = range
            .split([',', ' '])
            .next()
            .and_then(|n| n.parse::<usize>().ok())
        else {
            continue;
        };
        let old: Vec<_> = body
            .split('\n')
            .filter_map(|s| s.strip_prefix('-'))
            .collect();
        let new: Vec<_> = body
            .split('\n')
            .filter_map(|s| s.strip_prefix('+'))
            .collect();
        // Git combines adjacent substitutions. Split only unambiguous, equal-sized
        // replacements, keeping both values and the original line number.
        if !old.is_empty()
            && old.len() == new.len()
            && header.lines().count() == 4
            && !old_blob.is_empty()
            && !body.contains("\\ No newline")
        {
            for (i, (a, b)) in old.iter().zip(new).enumerate() {
                delta.edits.insert(
                    (name.clone(), format!("{}\n-{a}\n+{b}", start + i)),
                    old_blob.clone(),
                );
            }
        } else {
            delta.edits.insert(
                (
                    name.clone(),
                    format!("{start}\n{}", body.trim_end_matches('\n')),
                ),
                index.into(),
            );
        }
    }
    // Empty files, mode changes and binary files require exact metadata.
    if before == delta.edits.len() || header.contains("\nold mode ") {
        delta
            .edits
            .insert((name, header.trim_end().into()), index.into());
    }
}

type Cache = HashMap<(String, String), Arc<Delta>>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);

fn load(path: &str, mut ids: HashSet<&str>) -> Result<HashMap<String, Arc<Delta>>, String> {
    let mut map = HashMap::new();
    if let Ok(cache) = CACHE.lock() {
        ids.retain(|id| {
            if let Some(d) = cache.get(&(path.into(), id.to_string())) {
                map.insert(id.to_string(), d.clone());
                return false;
            }
            true
        });
    }
    for group in ids.into_iter().collect::<Vec<_>>().chunks(48) {
        let mut args = vec![
            "log",
            "--no-walk",
            "--format=%x00%H %P",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-show-signature",
            "--full-index",
            "--no-notes",
            "-p",
            "-U0",
        ];
        args.extend_from_slice(group);
        args.push("--");
        let output = crate::git_output(path, &args)?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        for raw in output.stdout.split(|b| *b == 0) {
            let Ok(text) = std::str::from_utf8(raw) else {
                continue;
            };
            let mut files = text.split("\ndiff --git ");
            let mut fields = files.next().unwrap().split_whitespace();
            let (Some(id), Some(parent), None) = (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            let mut delta = Delta {
                parent: parent.into(),
                ..Default::default()
            };
            for file in files {
                parse_file(&mut delta, file)
            }
            let d = Arc::new(delta);
            if raw.len() < 32768 && d.edits.len() < 128 {
                if let Ok(mut cache) = CACHE.lock() {
                    if cache.len() >= 512 {
                        cache.clear()
                    }
                    cache.insert((path.into(), id.into()), d.clone());
                }
            }
            map.insert(id.into(), d);
        }
    }
    Ok(map)
}

#[derive(Serialize, Debug)]
pub(crate) struct Relation {
    pub oid: String,
    pub commits: Vec<String>,
    pub full: bool,
    pub current: bool,
}

#[tauri::command]
pub async fn commit_history(
    path: String,
    sources: Vec<String>,
    history: Vec<String>,
    tip: String,
) -> Result<Vec<Relation>, String> {
    run_blocking(move || inspect(&path, &sources, &history, &tip)).await
}

pub(crate) fn inspect(
    path: &str,
    sources: &[String],
    history: &[String],
    tip: &str,
) -> Result<Vec<Relation>, String> {
    let ids: HashSet<_> = sources.iter().chain(history).map(String::as_str).collect();
    if ids
        .iter()
        .any(|s| !matches!(s.len(), 40 | 64) || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("无效的提交 ID".into());
    }
    let map = load(path, ids)?;
    let mut index = HashMap::new();
    for (rank, id) in history.iter().enumerate() {
        if let Some(d) = map.get(id) {
            for edit in d.edits.keys() {
                index.entry(edit).or_insert_with(Vec::new).push(rank)
            }
        }
    }
    let mut jobs = Vec::new();
    let mut checks = HashSet::new();
    for oid in sources {
        let Some(src) = map.get(oid) else { continue };
        let ranks: std::collections::BTreeSet<_> = src
            .edits
            .keys()
            .filter_map(|e| index.get(e))
            .flatten()
            .copied()
            .collect();
        if ranks.is_empty() {
            continue;
        }
        for &rank in &ranks {
            let id = &history[rank];
            for target in [id, &map[id].parent] {
                checks.insert((oid.clone(), Some(src.parent.clone()), target.clone()));
            }
        }
        jobs.push((oid, src, ranks));
    }
    let mut contained = HashSet::new();
    for batch in checks.into_iter().collect::<Vec<_>>().chunks(120) {
        detect_applied_pairs(path, batch, &mut contained)?;
    }
    let targets: HashSet<_> = history.iter().collect();
    let mut results = Vec::new();
    for (oid, src, ranks) in jobs {
        let mut best = None;
        // Newest first. Require an actual transition, never credit an unrelated
        // later commit merely because its tree still contains the source edit.
        for rank in ranks {
            let id = &history[rank];
            if contained.contains(&(oid.clone(), map[id].parent.clone())) {
                continue;
            }
            let merged = contained.contains(&(oid.clone(), id.clone()));
            let mut missing: HashSet<_> = src.edits.keys().collect();
            let mut commits = Vec::new();
            let mut cursor = id;
            let mut exact = true;
            // Only follow a continuous first-parent chain for split changes.
            while let Some(step) = map.get(cursor).filter(|_| targets.contains(cursor)) {
                let count = missing.len();
                missing.retain(|e| {
                    let Some(blob) = step.edits.get(*e) else {
                        return true;
                    };
                    exact &= !blob.is_empty() && blob == &src.edits[*e];
                    false
                });
                if missing.len() != count {
                    commits.push(cursor.clone())
                }
                if missing.is_empty() || !merged {
                    break;
                }
                cursor = &step.parent;
            }
            // With identical preimages, adjacent extra replacements may cause a
            // textual merge conflict despite every original edit matching.
            let full = missing.is_empty() && (merged || (exact && commits.len() == 1));
            if full || (best.is_none() && !missing.is_empty()) {
                let mut head = tip;
                while head != id {
                    let Some(step) = map.get(head) else { break };
                    if step
                        .edits
                        .keys()
                        .any(|(file, _)| src.edits.keys().any(|(f, _)| f == file))
                    {
                        break;
                    }
                    head = &step.parent;
                }
                best = Some(Relation {
                    oid: oid.clone(),
                    commits,
                    full,
                    current: full && head == id,
                });
            }
            if full {
                break;
            }
        }
        results.extend(best);
    }
    Ok(results)
}
