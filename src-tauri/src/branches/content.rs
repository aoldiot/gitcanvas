use crate::{git, run_blocking};
use serde::Serialize;

#[derive(Serialize, Debug)]
pub struct Change {
    status: char,
    path: String,
    previous: Option<String>,
    pub(crate) added: Option<usize>,
    pub(crate) removed: Option<usize>,
}

pub fn changes(
    repo: &str,
    base: &str,
    target: &str,
    ignore_space: bool,
) -> Result<Vec<Change>, String> {
    super::validate_tips(base, target)?;
    let mut args = vec![
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--raw",
        "--numstat",
        "-z",
        "-M",
    ];
    if ignore_space {
        args.push("-w");
    }
    args.extend([base, target, "--"]);
    parse(&git(repo, &args)?)
}

// With -z, Git emits raw records first, then a separate numstat section.
// Rename records in both sections contain two NUL-terminated paths.
fn parse(raw: &str) -> Result<Vec<Change>, String> {
    let err = "无法解析文件差异";
    let mut parts = raw.split_terminator('\0');
    let mut out = Vec::new();
    while let Some(header) = parts.next() {
        if !header.starts_with(':') {
            return Err(err.into());
        }
        let status = header
            .split_whitespace()
            .last()
            .and_then(|s| s.chars().next())
            .ok_or(err)?;
        let previous = if matches!(status, 'R' | 'C') {
            Some(parts.next().ok_or(err)?.to_owned())
        } else {
            None
        };
        let path = parts.next().ok_or(err)?.to_owned();
        out.push(Change {
            status,
            path,
            previous,
            added: None,
            removed: None,
        });
        if parts.clone().next().is_none_or(|s| !s.starts_with(':')) {
            break;
        }
    }
    for file in &mut out {
        let mut fields = parts.next().ok_or(err)?.splitn(3, '\t');
        let count = |s: &str| {
            if s == "-" {
                Ok(None)
            } else {
                s.parse::<usize>().map(Some).map_err(|_| err)
            }
        };
        file.added = count(fields.next().ok_or(err)?)?;
        file.removed = count(fields.next().ok_or(err)?)?;
        let mut name = fields.next().ok_or(err)?;
        if name.is_empty() {
            if file.previous.as_deref() != parts.next() {
                return Err(err.into());
            }
            name = parts.next().ok_or(err)?;
        }
        if file.path != name {
            return Err(err.into());
        }
    }
    if parts.next().is_some() {
        return Err(err.into());
    }
    Ok(out)
}

#[tauri::command]
pub async fn branch_files(
    path: String,
    base: String,
    target: String,
    ignore_space: bool,
) -> Result<Vec<Change>, String> {
    run_blocking(move || changes(&path, &base, &target, ignore_space)).await
}

#[tauri::command]
pub async fn branch_patch(
    path: String,
    base: String,
    target: String,
    ignore_space: bool,
    file: String,
    previous: Option<String>,
) -> Result<String, String> {
    super::validate_tips(&base, &target)?;
    run_blocking(move || {
        let mut args = vec![
            "--literal-pathspecs",
            "-c",
            "core.quotePath=false",
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "-M",
        ];
        if ignore_space {
            args.push("-w");
        }
        args.extend([&base, &target, "--", &file]);
        if let Some(old) = previous.as_deref() {
            args.push(old);
        }
        git(&path, &args)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_binary() {
        let files = parse(concat!(
            ":100644 100644 a b R090\0old\0a\tb\0:100644 100644 c d M\0中文\n.png\0",
            "2\t1\t\0old\0a\tb\0-\t-\t中文\n.png\0"
        ))
        .unwrap();
        assert_eq!(files[0].added, Some(2));
        assert_eq!(files[0].previous.as_deref(), Some("old"));
        assert_eq!(files[1].removed, None);
        assert!(parse("").unwrap().is_empty());
        assert!(parse(":100644 100644 a b M\0foo\0").is_err());
    }
}
