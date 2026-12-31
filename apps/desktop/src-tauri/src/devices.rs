//! Read only the current user's computers. Never return the raw Tailscale status to the webview.
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio, time::Duration};

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    state: String,
    #[serde(rename = "MagicDNSSuffix")]
    suffix: String,
    #[serde(rename = "Self")]
    this: Node,
    #[serde(rename = "Peer")]
    peers: Option<std::collections::HashMap<String, Node>>,
}

#[derive(Deserialize)]
struct Node {
    #[serde(rename = "ID")]
    id: String,
    #[serde(rename = "UserID")]
    user: u64,
    #[serde(rename = "DNSName")]
    dns: String,
    #[serde(rename = "OS")]
    os: String,
    #[serde(rename = "Online")]
    online: bool,
    #[serde(rename = "Expired", default)]
    expired: bool,
    #[serde(rename = "ShareeNode", default)]
    shared: bool,
    #[serde(rename = "Tags")]
    tags: Option<Vec<String>>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Computer {
    id: String,
    name: String,
    dns: String,
    online: bool,
}

fn label(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 63
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn computers(raw: &[u8]) -> Result<Vec<Computer>, String> {
    let status: Status = serde_json::from_slice(raw)
        .map_err(|_| "Couldn’t read Tailscale devices. Check that Tailscale is signed in.")?;
    if status.state != "Running" || status.this.user == 0 {
        return Err("Connect Tailscale on this Mac, then refresh.".into());
    }
    let suffix = status.suffix.trim_end_matches('.').to_ascii_lowercase();
    if !suffix.strip_suffix(".ts.net").is_some_and(label) {
        return Err("Enable Tailscale MagicDNS to connect a PC.".into());
    }
    let mut list = Vec::new();
    for p in status.peers.unwrap_or_default().into_values() {
        if p.os != "windows"
            || p.user != status.this.user
            || p.shared
            || p.expired
            || p.id.is_empty()
            || p.id == status.this.id
            || p.tags.is_some_and(|tags| !tags.is_empty())
        {
            continue;
        }
        let dns = p.dns.trim_end_matches('.').to_ascii_lowercase();
        let Some(name) = dns.strip_suffix(&format!(".{suffix}")).filter(|s| label(s)) else {
            continue;
        };
        list.push(Computer {
            id: p.id,
            name: name.into(),
            dns,
            online: p.online,
        });
    }
    list.sort_by(|a, b| b.online.cmp(&a.online).then_with(|| a.name.cmp(&b.name)));
    Ok(list)
}

fn status_command(binary: &str) -> tokio::process::Command {
    // Without a terminal the macOS app binary otherwise starts the GUI,
    // exits successfully and writes a non-JSON message on stdout.
    let mut command = tokio::process::Command::new(binary);
    command
        .env("TAILSCALE_BE_CLI", "1")
        .args(["status", "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    command
}

#[tauri::command]
pub async fn emp_computers(webview: tauri::Webview) -> Result<Vec<Computer>, String> {
    if webview.label() != "main" {
        return Err("Only the main EMP window can list computers.".into());
    }
    let binary = [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
    .ok_or("Install Tailscale on both computers.")?;
    let child = status_command(binary)
        .spawn()
        .map_err(|_| "Couldn’t start Tailscale.")?;
    let output = tokio::time::timeout(Duration::from_secs(6), child.wait_with_output())
        .await
        .map_err(|_| "Tailscale took too long. Open it and refresh.")?
        .map_err(|_| "Couldn’t reach Tailscale.")?;
    if !output.status.success() {
        return Err("Open Tailscale and sign in, then refresh.".into());
    }
    computers(&output.stdout)
}

/// Launch only the local, separately signed viewer. The PC cannot invoke it.
/// Both processes recheck the device so an old row cannot pick a new owner.
#[tauri::command]
pub async fn emp_view_screen(webview: tauri::Webview, id: String) -> Result<(), String> {
    if !emp_computers(webview)
        .await?
        .iter()
        .any(|p| p.id == id && p.online)
    {
        return Err("Connect the PC to Tailscale and refresh.".into());
    }
    let home = std::env::var_os("HOME").ok_or("Can’t locate the Applications folder.")?;
    let viewer = Path::new(&home).join("Applications/EMP Screen.app");
    if !viewer.is_dir() {
        return Err("Install EMP Screen in your Mac user’s Applications folder.".into());
    }
    let result = tokio::process::Command::new("/usr/bin/open")
        .arg(viewer)
        .args(["--args", "--pc", &id])
        .output()
        .await;
    if result.is_ok_and(|o| o.status.success()) {
        Ok(())
    } else {
        Err("Couldn’t open EMP Screen. Check the installation on this Mac.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn discovery_forces_cli_mode_without_a_terminal() {
        let command = status_command("tailscale");
        assert!(command.as_std().get_envs().any(|(key, value)| {
            key == "TAILSCALE_BE_CLI" && value == Some(std::ffi::OsStr::new("1"))
        }));
    }

    #[test]
    #[ignore = "requires a signed-in Mac with an online Windows peer"]
    fn personal_windows_pc_is_discoverable() {
        let mut command =
            status_command("/Applications/Tailscale.app/Contents/MacOS/Tailscale").into_std();
        for name in ["TERM", "TERM_PROGRAM", "SHELL", "SSH_TTY", "COLORTERM"] {
            command.env_remove(name);
        }
        let output = command.current_dir("/").output().unwrap();
        assert!(output.status.success());
        assert!(computers(&output.stdout).unwrap().iter().any(|p| p.online));
    }

    #[test]
    fn only_personal_windows_peers_in_this_tailnet() {
        let node = json!({"UserID":12,"ID":"id","DNSName":"PC.tail1.ts.net.","OS":"windows","Online":true});
        let mut status = json!({"BackendState":"Running","Self":node,"MagicDNSSuffix":"tail1.ts.net","Peer":{"good":node}});
        status["Self"]["ID"] = json!("mac");
        for (key, value) in [
            ("UserID", json!(13)),
            ("OS", json!("iOS")),
            ("ShareeNode", json!(true)),
            ("Tags", json!(["tag:server"])),
            ("DNSName", json!("pc.other.ts.net.")),
            ("DNSName", json!("bad.host.tail1.ts.net.")),
            ("DNSName", json!("a@b.tail1.ts.net.")),
            ("Expired", json!(true)),
        ] {
            let mut bad = node.clone();
            bad[key] = value;
            status["Peer"]["bad"] = bad;
            let result = computers(&serde_json::to_vec(&status).unwrap()).unwrap();
            assert_eq!(result.len(), 1);
            assert_eq!(result[0].dns, "pc.tail1.ts.net");
        }
        status["BackendState"] = json!("Stopped");
        assert!(computers(&serde_json::to_vec(&status).unwrap()).is_err());
    }
}
