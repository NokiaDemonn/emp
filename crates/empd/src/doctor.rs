//! What's installed and what can be imported.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Result;
use emp_protocol::{DoctorReport, Harness, HarnessStatus, ImportSourceKind, SourceStatus};

use crate::state::State;

/// CLI binary for each harness.
const HARNESS_BINARIES: &[(Harness, &str)] = &[
    (Harness::Pi, "pi"),
    (Harness::Hermes, "hermes"),
    (Harness::Claude, "claude"),
    (Harness::Codex, "codex"),
    (Harness::Gemini, "gemini"),
    (Harness::Cursor, "cursor-agent"),
    (Harness::Antigravity, "agy"),
];

pub async fn report(state: &State) -> Result<DoctorReport> {
    let mut checks = Vec::new();
    for &(harness, bin) in HARNESS_BINARIES {
        checks.push(tokio::spawn(probe(harness, bin)));
    }
    let mut harnesses = Vec::new();
    for c in checks {
        harnesses.push(c.await?);
    }
    let (shell, _) = default_shell();
    harnesses.push(HarnessStatus {
        harness: Harness::Shell,
        installed: is_executable(&shell),
        path: Some(shell.to_string_lossy().into_owned()),
        version: None,
    });

    let sources = state
        .with_store(|s| {
            ImportSourceKind::ALL
                .into_iter()
                .map(|kind| {
                    let importer = emp_import::by_kind(kind);
                    let (thread_count, agent_count) = s.source_counts(kind)?;
                    Ok(SourceStatus {
                        source: kind,
                        found: importer.found(),
                        paths: importer.paths().iter().map(|p| p.to_string_lossy().into_owned()).collect(),
                        thread_count,
                        agent_count,
                        last_import_at: s.last_import_at(kind)?,
                    })
                })
                .collect::<Result<Vec<_>>>()
        })
        .await?;

    Ok(DoctorReport {
        daemon_version: env!("CARGO_PKG_VERSION").into(),
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        harnesses,
        sources,
    })
}

async fn probe(harness: Harness, bin: &'static str) -> HarnessStatus {
    let Some(path) = which(bin) else {
        return HarnessStatus { harness, installed: false, path: None, version: None };
    };
    let version = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new(&path).arg("--version").kill_on_drop(true).output(),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .and_then(|out| {
        let text = String::from_utf8_lossy(if out.stdout.is_empty() { &out.stderr } else { &out.stdout }).into_owned();
        text.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| emp_import::util::truncate(l, 120))
    });
    HarnessStatus { harness, installed: true, path: Some(path.to_string_lossy().into_owned()), version }
}

/// Finds an executable shared by the doctor, structured drivers and terminal launches.
pub fn which(bin: &str) -> Option<PathBuf> {
    let bin = Path::new(bin);
    if bin.is_absolute() {
        return executable_candidate(bin, cfg!(windows)).filter(|p| is_executable(p));
    }
    bin.file_name().filter(|name| *name == bin.as_os_str())?;
    search_dirs().into_iter().filter_map(|d| executable_candidate(&d.join(bin), cfg!(windows))).find(|p| is_executable(p))
}

fn executable_candidate(path: &Path, windows: bool) -> Option<PathBuf> {
    if !windows {
        return Some(path.to_owned());
    }
    // ConPTY starts executables directly. Do not implicitly run npm batch or PowerShell shims.
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("exe") => Some(path.to_owned()),
        None => Some(path.with_extension("exe")),
        _ => None,
    }
}

pub fn search_dirs() -> Vec<PathBuf> {
    let home = emp_core::paths::home_dir();
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    let extras = [home.join(".local/bin"), home.join(".cargo/bin"), home.join(".bun/bin")];
    let unix_extras = [home.join(".npm-global/bin"), PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")];
    for extra in extras.into_iter().chain(unix_extras.into_iter().filter(|_| cfg!(unix))) {
        if !dirs.contains(&extra) {
            dirs.push(extra);
        }
    }
    if cfg!(windows) {
        // A relative PATH entry could resolve against the selected project's working directory.
        dirs.retain(|p| p.is_absolute());
    }
    dirs
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(windows)]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

#[cfg(unix)]
pub fn default_shell() -> (PathBuf, &'static [&'static str]) {
    let shell = std::env::var_os("SHELL").map(PathBuf::from).filter(|p| p.is_absolute() && is_executable(p));
    (shell.unwrap_or_else(|| PathBuf::from("/bin/zsh")), &["-l"])
}

#[cfg(windows)]
pub fn default_shell() -> (PathBuf, &'static [&'static str]) {
    let root = std::env::var_os("SystemRoot").map(PathBuf::from).filter(|p| p.is_absolute());
    let shell = root.unwrap_or_else(|| PathBuf::from(r"C:\Windows")).join("System32").join("cmd.exe");
    (shell, &["/D"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_lookup_only_accepts_native_executables() {
        for (name, expected) in [("codex", Some("codex.exe")), ("Claude.ExE", Some("Claude.ExE")), ("pi.cmd", None), ("pi.ps1", None)] {
            assert_eq!(executable_candidate(Path::new(name), true), expected.map(PathBuf::from));
        }
        assert_eq!(executable_candidate(Path::new("my.cli"), false), Some(PathBuf::from("my.cli")));
    }

    #[test]
    fn explicit_executable_path_preserves_directory_spaces() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("Program Files");
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join(if cfg!(windows) { "agent.exe" } else { "agent" });
        std::fs::write(&path, b"fixture, never run").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(which(path.to_str().unwrap()), None);
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert_eq!(which(path.to_str().unwrap()), Some(path));
        assert_eq!(which("./agent"), None);
    }

    #[cfg(windows)]
    #[test]
    fn default_windows_shell_is_system_cmd_without_autorun() {
        let (shell, args) = default_shell();
        assert!(shell.is_absolute());
        assert!(shell.ends_with(Path::new("System32").join("cmd.exe")));
        assert_eq!(args, ["/D"]);
    }
}
