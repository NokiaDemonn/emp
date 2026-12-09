//! On-disk layout of EMP's data directory.
//!
//! ```text
//! ~/Library/Application Support/EMP/      (0700)
//!   emp.db          SQLite store
//!   daemon.json     discovery file for clients (0600)
//!   token           bearer token for clients (0600)
//!   empd.sock       Unix socket (newline-delimited JSON-RPC)
//!   desk/           working dir of the Desk coordinator agent
//! ```
//!
//! Windows uses `%LOCALAPPDATA%\EMP` with a protected user/SYSTEM DACL instead of Unix modes.
//! `EMP_DATA_DIR` overrides the location (tests, side-by-side dev builds).

use std::fs;
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

#[cfg(windows)]
mod windows;

pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("EMP_DATA_DIR") {
        return PathBuf::from(dir);
    }
    default_data_dir()
}

#[cfg(windows)]
fn default_data_dir() -> PathBuf {
    // Match the Node development host, including a customized LOCALAPPDATA environment.
    std::env::var_os("LOCALAPPDATA")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join("AppData/Local"))
        .join("EMP")
}

#[cfg(not(windows))]
fn default_data_dir() -> PathBuf {
    dirs::data_dir().unwrap_or_else(|| home_dir().join("Library/Application Support")).join("EMP")
}

pub fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

pub fn db_path(data: &Path) -> PathBuf {
    data.join("emp.db")
}

pub fn token_path(data: &Path) -> PathBuf {
    data.join("token")
}

pub fn discovery_path(data: &Path) -> PathBuf {
    data.join("daemon.json")
}

pub fn socket_path(data: &Path) -> PathBuf {
    data.join("empd.sock")
}

/// Creates the data dir with owner-only permissions.
pub fn ensure_data_dir(data: &Path) -> Result<()> {
    ensure_profile_root(data)?;
    #[cfg(windows)]
    windows::protect_children(data)?;
    Ok(())
}

fn ensure_profile_root(data: &Path) -> Result<()> {
    #[cfg(windows)]
    anyhow::ensure!(data.is_absolute(), "EMP's Windows data directory must be absolute");
    fs::create_dir_all(data).with_context(|| format!("create {}", data.display()))?;
    #[cfg(unix)]
    fs::set_permissions(data, fs::Permissions::from_mode(0o700))?;
    #[cfg(windows)]
    windows::protect_path(data)?;
    Ok(())
}

/// Writes privately before replacing the destination. Unique temporary files avoid concurrent
/// writers sharing a `.tmp` path. The data directory must already have been protected.
pub fn write_private(path: &Path, contents: &[u8]) -> Result<()> {
    let parent = path.parent().context("private file needs a parent directory")?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    #[cfg(windows)]
    windows::protect_path(tmp.path())?;
    tmp.write_all(contents)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).with_context(|| format!("replace {}", path.display()))?;
    Ok(())
}

/// The lock file stays on disk; the OS releases the lock even after a crash. Keep this guard
/// for the whole daemon lifetime and acquire it before opening the store or creating a token.
/// Windows uses LockFileEx through Rust's native file-lock API.
pub struct DaemonLock(fs::File);

impl DaemonLock {
    pub fn acquire(data: &Path) -> Result<Option<Self>> {
        // Do not walk an active daemon's profile while its store and terminal logs are changing.
        ensure_profile_root(data)?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
            options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let file = options.open(data.join("empd.lock")).context("open daemon profile lock")?;
        #[cfg(windows)]
        windows::protect_path(&data.join("empd.lock"))?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Self(file))),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(e)) => Err(e).context("lock daemon profile"),
        }
    }
}

impl Drop for DaemonLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// What a client needs to find and authenticate to a running daemon.
/// The token itself lives in the `token` file next to it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub daemon_version: String,
    pub protocol_version: u32,
    pub pid: u32,
    pub socket: String,
    pub ws_url: String,
    pub token_path: String,
}

pub fn read_discovery(data: &Path) -> Result<Discovery> {
    #[cfg(windows)]
    windows::protect_path(&discovery_path(data))?;
    let raw = fs::read(discovery_path(data)).context("daemon.json not found; is empd running?")?;
    Ok(serde_json::from_slice(&raw)?)
}

pub fn read_token(data: &Path) -> Result<String> {
    #[cfg(windows)]
    windows::protect_path(&token_path(data))?;
    Ok(fs::read_to_string(token_path(data))?.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_writes_replace_and_keep_only_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("EMP spaces café");
        ensure_data_dir(&profile).unwrap();
        let path = token_path(&profile);
        write_private(&path, b"synthetic first token").unwrap();
        write_private(&path, b"synthetic replacement").unwrap();
        assert_eq!(read_token(&profile).unwrap(), "synthetic replacement");
        assert_eq!(fs::read_dir(&profile).unwrap().count(), 1);
        #[cfg(unix)]
        {
            assert_eq!(fs::metadata(&profile).unwrap().permissions().mode() & 0o777, 0o700);
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn lock_is_exclusive_per_profile_and_survives_stale_files() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("first");
        let b = dir.path().join("second");
        let first = DaemonLock::acquire(&a).unwrap().unwrap();
        assert!(DaemonLock::acquire(&a).unwrap().is_none());
        let other = DaemonLock::acquire(&b).unwrap().unwrap();
        drop(first);
        assert!(a.join("empd.lock").is_file());
        assert!(DaemonLock::acquire(&a).unwrap().is_some());
        drop(other);
    }

    #[test]
    fn profile_lock_subprocess_helper() {
        let Some(path) = std::env::var_os("EMP_TEST_LOCK_PROFILE") else { return };
        let _lock = DaemonLock::acquire(Path::new(&path)).unwrap().expect("child owns profile");
        println!("EMP_TEST_LOCK_HELD");
        std::io::stdout().flush().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(30));
    }

    #[test]
    fn profile_lock_excludes_another_process_and_releases_after_crash() {
        use std::io::BufRead;
        use std::process::{Child, Command, Stdio};
        use std::time::Duration;

        struct OwnedChild(Child);
        impl Drop for OwnedChild {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("EMP child café");
        let mut child = OwnedChild(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "paths::tests::profile_lock_subprocess_helper", "--nocapture"])
                .env("EMP_TEST_LOCK_PROFILE", &profile)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        );
        let stdout = child.0.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines() {
                if line.unwrap().contains("EMP_TEST_LOCK_HELD") {
                    let _ = tx.send(());
                    break;
                }
            }
        });
        rx.recv_timeout(Duration::from_secs(10)).expect("child acquired the lock");
        assert!(DaemonLock::acquire(&profile).unwrap().is_none());
        child.0.kill().unwrap();
        child.0.wait().unwrap();
        let _recovered = DaemonLock::acquire(&profile).unwrap().expect("OS released the crashed process's lock");
    }

    #[cfg(windows)]
    #[test]
    fn windows_default_profile_uses_local_app_data() {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap();
        assert_eq!(default_data_dir(), local.join("EMP"));
        assert!(default_data_dir().is_absolute());
        assert!(ensure_data_dir(Path::new("relative-profile")).is_err());
    }
}
