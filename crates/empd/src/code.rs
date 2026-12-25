//! Local lookup only. No shell, persistent source index, background inference or file writes.
//! Re-open each component relative to a directory descriptor when delivering an excerpt.

use std::collections::{BTreeMap, VecDeque};
use std::ffi::CString;
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Result, bail, ensure};
use emp_protocol::{CodeExcerpt, CodeLookup, CodeMatches, CodeReference, TurnChanges};
use sha2::{Digest, Sha256};

use crate::{memory, state::State};

const MAX_ONE: usize = 2 * 1024 * 1024;
const MAX_READ: usize = 32 * 1024 * 1024;
const MAX_EXCERPT: usize = 4096;
const MAX_PATHS: usize = 5000;
const MAX_MATCHES: usize = 8;
const EXCLUDED: &[&str] = &[
    "node_modules",
    "vendor",
    "target",
    "dist",
    "build",
    "coverage",
    "out",
    "deriveddata",
    "keychains",
    "credentials",
    "secrets",
    "private",
    "library",
    "pods",
    "venv",
    "__pycache__",
];
const TYPES: &[&str] = &[
    "ts", "tsx", "js", "jsx", "mjs", "cjs", "rs", "py", "swift", "go", "vue", "svelte", "css", "scss", "html", "c", "cpp",
    "h", "hpp", "lua", "luau", "java", "kt", "rb", "cs",
];
fn clean(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && name.len() <= 200
        && !name.contains(['\\', ':', '<', '>', '"', '\u{0060}'])
        && !name.chars().any(char::is_control)
        && !EXCLUDED.contains(&name.to_ascii_lowercase().as_str())
}
fn source_path(path: &str) -> bool {
    let mut parts = path.split('/');
    path.len() <= 512
        && parts.clone().count() <= 20
        && parts.all(clean)
        && path
            .rsplit_once('.')
            .is_some_and(|(_, ext)| TYPES.contains(&ext.to_ascii_lowercase().as_str()))
        && !path.to_lowercase().contains(".min.")
}
fn allowed_root(root: &Path) -> bool {
    let home = emp_core::paths::home_dir();
    root.is_dir()
        && !home.starts_with(root)
        && !["Desktop", "Documents", "Downloads", "Library"]
            .iter()
            .any(|n| home.join(n) == root)
        && !root.starts_with(home.join("Library"))
        && !root.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        && root.components().count() >= 3
}

pub fn verified_root(store: &emp_core::Store, project: &str) -> Option<PathBuf> {
    let raw = store.project_root(project).ok()??;
    let root = emp_import::util::expand_home(&raw).canonicalize().ok()?;
    (memory::matches_root(&raw, &root) && allowed_root(&root)).then_some(root)
}

fn read(root: &Path, relative: &str) -> Result<String> {
    ensure!(source_path(relative), "Choose a project source file.");
    read_text(root, relative)
}

/// Bounded, no-follow read for a known project-relative path (also used for draft previews).
pub fn read_text(root: &Path, relative: &str) -> Result<String> {
    ensure!(
        !relative.is_empty() && relative.split('/').all(clean),
        "Unsupported source path."
    );
    let mut parent = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(root)?;
    let mut names = relative.split('/').peekable();
    while let Some(name) = names.next() {
        let name = CString::new(name)?;
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | libc::O_NONBLOCK
            | if names.peek().is_some() { libc::O_DIRECTORY } else { 0 };
        // SAFETY: parent stays open, name is a NUL-terminated single component, no O_CREAT.
        let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            bail!("Source unavailable or outside this project.");
        }
        // SAFETY: openat returned a fresh descriptor. File now owns exactly that descriptor.
        parent = unsafe { File::from_raw_fd(fd) };
    }
    let meta = parent.metadata()?;
    ensure!(
        meta.is_file() && meta.len() <= MAX_ONE as u64,
        "Choose a regular source file up to 2 MiB."
    );
    let mut text = String::new();
    parent.take(MAX_ONE as u64 + 1).read_to_string(&mut text)?;
    ensure!(
        !text.contains('\0') && text.len() <= MAX_ONE,
        "Choose a smaller UTF-8 source file."
    );
    Ok(text)
}

/// Bounded breadth-first walk. An incomplete inventory never counts as a verified snapshot.
fn paths(root: &Path) -> (Vec<String>, bool) {
    let mut queue = VecDeque::from([PathBuf::new()]);
    let mut files = Vec::new();
    let mut limited = false;
    let mut visited = 0;
    let start = Instant::now();
    'walk: while let Some(dir) = queue.pop_front() {
        let absolute = root.join(&dir);
        if !absolute.canonicalize().is_ok_and(|path| path == absolute) {
            limited = true;
            continue;
        }
        let Ok(entries) = std::fs::read_dir(absolute) else {
            limited = true;
            continue;
        };
        for entry in entries {
            visited += 1;
            if visited > MAX_PATHS * 3 || files.len() >= MAX_PATHS || start.elapsed() > Duration::from_secs(2) {
                limited = true;
                break 'walk;
            }
            let Ok(entry) = entry else {
                limited = true;
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                limited = true;
                continue;
            };
            if !clean(&name) {
                continue;
            }
            let Ok(kind) = entry.file_type() else {
                limited = true;
                continue;
            };
            let path = dir.join(&name);
            if kind.is_dir() {
                if path.components().count() >= 20 {
                    limited = true;
                } else {
                    queue.push_back(path);
                }
            } else if kind.is_file()
                && let Some(s) = path.to_str()
                && source_path(s)
            {
                files.push(s.to_owned());
            }
        }
    }
    files.sort();
    (files, limited)
}

pub type Snapshot = BTreeMap<String, [u64; 7]>;

pub fn snapshot(root: &Path) -> Option<Snapshot> {
    let (files, limited) = paths(root);
    if limited {
        return None;
    }
    let mut stamps = BTreeMap::new();
    for path in files {
        let meta = root.join(&path).symlink_metadata().ok()?;
        if !meta.is_file() {
            return None;
        }
        stamps.insert(
            path,
            [
                meta.dev(),
                meta.ino(),
                meta.len(),
                meta.mtime() as u64,
                meta.mtime_nsec() as u64,
                meta.ctime() as u64,
                meta.ctime_nsec() as u64,
            ],
        );
    }
    Some(stamps)
}

pub fn changes(before: &Snapshot, after: &Snapshot) -> TurnChanges {
    let mut out = TurnChanges {
        added: vec![],
        edited: vec![],
        removed: vec![],
        total: 0,
    };
    let mut push = |files: &mut Vec<String>, path: &String| {
        out.total += 1;
        if out.total <= 40 {
            files.push(path.clone());
        }
    };
    for (name, stamp) in before {
        match after.get(name) {
            Some(new) if new != stamp => push(&mut out.edited, name),
            None => push(&mut out.removed, name),
            _ => (),
        }
    }
    for name in after.keys().filter(|n| !before.contains_key(*n)) {
        push(&mut out.added, name);
    }
    out
}

pub fn fingerprint(root: &Path) -> Option<String> {
    let stamps = snapshot(root)?;
    if stamps.is_empty() {
        return None;
    }
    let mut hash = Sha256::new();
    for (path, stamp) in stamps {
        hash.update(path.as_bytes());
        for n in stamp {
            hash.update(n.to_le_bytes());
        }
    }
    Some(hex::encode(hash.finalize()))
}

fn private(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    [
        "-----begin",
        "api_key=",
        "api_key =",
        "bearer ",
        "ghp_",
        "sk-proj-",
        "password=",
        "password =",
        "github_pat_",
        "private key",
        "secret_key",
        "client_secret",
    ]
    .iter()
    .any(|s| lower.contains(s))
}

fn excerpt(project: &str, path: &str, text: &str, at: usize, declaration: bool) -> Result<CodeExcerpt> {
    let lines: Vec<_> = text.lines().collect();
    ensure!(
        at < lines.len() && lines[at].len() <= MAX_EXCERPT,
        "Line unavailable or too long."
    );
    let mut first = at;
    let mut last = at;
    let mut used = lines[at].len();
    for offset in 1..=12 {
        if offset <= 4 && first > 0 && used + lines[first - 1].len() < MAX_EXCERPT {
            first -= 1;
            used += lines[first].len() + 1;
        }
        if last + 1 < lines.len() && used + lines[last + 1].len() < MAX_EXCERPT {
            last += 1;
            used += lines[last].len() + 1;
        }
    }
    let snippet = lines[first..=last].join("\n");
    ensure!(!private(&snippet), "That excerpt may contain sensitive values.");
    Ok(CodeExcerpt {
        source: CodeReference {
            project_id: project.to_owned(),
            path: path.to_owned(),
            line: (at + 1) as u32,
            revision: hex::encode(Sha256::digest(text.as_bytes())),
        },
        text: snippet,
        start: first as u32 + 1,
        end: last as u32 + 1,
        declaration,
    })
}

pub fn check(root: &Path, project: &str, item: &CodeReference) -> Result<CodeExcerpt> {
    ensure!(
        project == item.project_id && item.line > 0,
        "Reference belongs to another project."
    );
    let text = read(root, &item.path)?;
    let piece = excerpt(project, &item.path, &text, (item.line - 1) as usize, false)?;
    ensure!(
        piece.source.revision == item.revision,
        "This file changed. Refresh its code excerpt before sending."
    );
    Ok(piece)
}

fn ident(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '$')
}
fn find_symbol(text: &str, symbol: &str) -> Option<(usize, bool)> {
    let mut fallback = None;
    for (i, line) in text.lines().enumerate() {
        if !line.contains(symbol) {
            continue;
        }
        let mut previous = "";
        for word in line.split(|c| !ident(c)).filter(|w| !w.is_empty()) {
            if word == symbol {
                if matches!(
                    previous,
                    "fn" | "function"
                        | "class"
                        | "struct"
                        | "enum"
                        | "interface"
                        | "type"
                        | "const"
                        | "let"
                        | "var"
                        | "static"
                        | "def"
                        | "func"
                        | "trait"
                        | "mod"
                        | "impl"
                        | "record"
                ) && !["//", "*", "#", "/*"]
                    .iter()
                    .any(|prefix| line.trim_start().starts_with(prefix))
                {
                    return Some((i, true));
                }
                fallback.get_or_insert((i, false));
            }
            previous = word;
        }
    }
    fallback
}

pub fn lookup(root: &Path, project: &str, query: &str) -> Result<CodeMatches> {
    let query = query.trim();
    ensure!(
        !query.is_empty() && query.len() <= 512,
        "Enter a symbol or a relative source path."
    );
    if let Some((file, number)) = query.rsplit_once(':') {
        let line = number
            .parse::<u32>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or_else(|| anyhow::anyhow!("Choose a positive line number."))?;
        let text = read(root, file)?;
        return Ok(CodeMatches {
            matches: vec![excerpt(project, file, &text, (line - 1) as usize, false)?],
            limited: false,
        });
    }
    if source_path(query) && !query.contains('#') {
        let text = read(root, query)?;
        return Ok(CodeMatches {
            matches: vec![excerpt(project, query, &text, 0, false)?],
            limited: false,
        });
    }
    let (file, symbol) = query
        .rsplit_once('#')
        .map_or((None, query), |(path, name)| (Some(path), name));
    ensure!(
        symbol.chars().all(ident) && !symbol.is_empty() && symbol.len() <= 128,
        "Enter an exact identifier, a file with a line number, or a path followed by #symbol."
    );
    let (paths, mut limited) = match file {
        Some(file) => {
            ensure!(source_path(file), "Choose a project source file.");
            (vec![file.to_string()], false)
        }
        None => paths(root),
    };
    let start = Instant::now();
    let mut used = 0;
    let mut declarations = Vec::new();
    let mut others = Vec::new();
    for path in paths {
        if start.elapsed() > Duration::from_secs(3) || used >= MAX_READ || declarations.len() == MAX_MATCHES {
            limited = true;
            break;
        }
        let Ok(text) = read(root, &path) else {
            limited = true;
            continue;
        };
        used += text.len();
        if !text.contains(symbol) {
            continue;
        }
        if let Some((at, declaration)) = find_symbol(&text, symbol) {
            if !declaration && others.len() == MAX_MATCHES {
                limited = true;
                continue;
            }
            if let Ok(piece) = excerpt(project, &path, &text, at, declaration) {
                if declaration {
                    declarations.push(piece);
                } else {
                    others.push(piece);
                }
            } else {
                limited = true;
            }
        }
    }
    declarations.append(&mut others);
    limited |= declarations.len() > MAX_MATCHES;
    declarations.truncate(MAX_MATCHES);
    Ok(CodeMatches {
        matches: declarations,
        limited,
    })
}

pub async fn search(state: &State, p: CodeLookup) -> Result<CodeMatches> {
    let (id, root) = state
        .with_store(move |s| {
            let target = memory::resolve_target(s, p.target)?;
            let id = target.project_id.ok_or_else(|| anyhow::anyhow!("Choose a project first."))?;
            let root = verified_root(s, &id).ok_or_else(|| anyhow::anyhow!("Choose a specific source project."))?;
            Ok((id, root))
        })
        .await?;
    tokio::task::spawn_blocking(move || lookup(&root, &id, &p.query)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_exact_declaration_beats_mentions_and_is_rechecked_before_sharing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let path = root.join("source.ts");
        let padding = "// Multibyte 🪐 text and hundreds of lines before a declaration\r\n".repeat(1600);
        std::fs::write(&path, format!("{padding}export function exactName() {{ return 1; }}")).unwrap();
        std::fs::write(root.join("a.ts"), "import { exactName } from './source';").unwrap();
        std::fs::write(root.join("b.ts"), "const exactNameExtended = 'nothing'").unwrap();
        let matches = lookup(&root, "project", "exactName").unwrap();
        assert_eq!(matches.matches.len(), 2);
        let piece = &matches.matches[0];
        assert!(piece.declaration && piece.source.line == 1601 && piece.end == 1601 && piece.text.len() < MAX_EXCERPT);
        let reference = &piece.source;
        assert!(check(&root, "same-name", reference).is_err());
        assert_eq!(check(&root, "project", reference).unwrap().text, piece.text);
        assert_eq!(lookup(&root, "project", "source.ts#exactName").unwrap().matches.len(), 1);
        let first = fingerprint(&root).unwrap();
        std::fs::write(&path, "export function exactName() { return 2; }").unwrap();
        assert_ne!(fingerprint(&root).unwrap(), first);
        assert!(check(&root, "project", reference).is_err());
        assert!(lookup(&root, "project", "source.ts:1601").is_err());
        std::fs::remove_file(path).unwrap();
        assert!(check(&root, "project", reference).is_err());
    }

    #[test]
    fn path_and_disclosure_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("outside.rs"), "fn outside() {}").unwrap();
        std::os::unix::fs::symlink(other.path(), root.join("link")).unwrap();
        std::os::unix::fs::symlink(other.path().join("outside.rs"), root.join("escape.rs")).unwrap();
        std::fs::write(root.join("sample.rs"), "fn local() {}\n").unwrap();
        std::fs::write(root.join("values.py"), "api_key = 'fake'\n").unwrap();
        assert_eq!(lookup(&root, "p", "sample.rs:1").unwrap().matches[0].text, "fn local() {}");
        for query in [
            "../outside.rs:1",
            "sample.rs:0",
            "escape.rs",
            "link/outside.rs:1",
            ".git/config.js",
            "auth.json",
            "values.py",
            "/absolute.rs:1",
        ] {
            assert!(lookup(&root, "p", query).is_err(), "{query}");
        }
        assert!(lookup(&root, "p", "outside").unwrap().matches.is_empty());
    }
}
