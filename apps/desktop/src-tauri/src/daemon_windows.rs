//! Start the bundled daemon when the protected profile has no responding peer. The desktop
//! window does not own the daemon's lifetime, so reopening EMP can attach to live terminals.

use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use emp_core::paths;
use emp_protocol::PROTOCOL_VERSION;
use serde::Serialize;
use serde_json::{Value, json};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const PROBE_TIMEOUT: Duration = Duration::from_millis(500);
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectInfo {
    ws_url: String,
    token: String,
    daemon_version: String,
}

fn probe(dir: &Path) -> Option<ConnectInfo> {
    let info = paths::read_discovery(dir).ok()?;
    let port: u16 = info.ws_url.strip_prefix("ws://127.0.0.1:")?.strip_suffix("/ws")?.parse().ok()?;
    if port == 0 || info.protocol_version != PROTOCOL_VERSION {
        return None;
    }
    let token = paths::read_token(dir).ok()?;
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let stream = TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(PROBE_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(PROBE_TIMEOUT)).ok()?;
    let (mut socket, _) = tungstenite::client(info.ws_url.as_str(), stream).ok()?;
    let request = json!({
        "jsonrpc": "2.0", "id": 1, "method": "hello",
        "params": { "protocolVersion": PROTOCOL_VERSION, "token": token,
            "client": { "kind": "desktop-bootstrap", "version": env!("CARGO_PKG_VERSION") } }
    });
    socket.send(tungstenite::Message::text(request.to_string())).ok()?;
    let response = socket.read().ok()?;
    let response: Value = serde_json::from_str(response.to_text().ok()?).ok()?;
    if response["id"] != 1 || response["result"]["protocolVersion"] != PROTOCOL_VERSION {
        return None;
    }
    let _ = socket.close(None);
    Some(ConnectInfo { ws_url: info.ws_url, token, daemon_version: info.daemon_version })
}

pub fn connect() -> Result<ConnectInfo, String> {
    let dir = paths::data_dir();
    if !dir.is_absolute() {
        return Err("EMP_DATA_DIR must be an absolute path on Windows.".into());
    }
    if let Some(info) = probe(&dir) {
        return Ok(info);
    }
    let exe = std::env::current_exe().map_err(|e| format!("Find EMP executable: {e}"))?;
    let daemon = exe.with_file_name("empd.exe");
    if !daemon.is_file() {
        return Err(format!("The bundled daemon is missing at {}.", daemon.display()));
    }
    let mut spawned = Command::new(&daemon)
        .arg("--data-dir")
        .arg(&dir)
        .args(["serve", "--ws-port", "0", "--no-initial-import"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Start the bundled EMP daemon: {e}"))?;
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    while Instant::now() < deadline {
        if let Some(info) = probe(&dir) {
            return Ok(info);
        }
        if let Some(status) = spawned.try_wait().map_err(|e| format!("Check bundled daemon startup: {e}"))?
            && !status.success()
        {
            return Err(format!("The bundled EMP daemon exited during startup ({status}). Profile: {}", dir.display()));
        }
        // A second window starting the same profile may lose the lock. Wait for the winner.
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(format!("The EMP daemon did not accept an authenticated connection for {}.", dir.display()))
}
