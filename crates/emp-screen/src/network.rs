//! A foreground Serve session dedicated to this window. No daemon credentials,
//! persistent Serve changes, phone endpoints, or inbound viewer connections.
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashMap, net::IpAddr, path::Path, process::Stdio, time::Duration};
use tokio::{
    process::{Child, Command},
    time::{sleep, timeout},
};

const PORT: &str = "8444";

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
    #[serde(rename = "TailscaleIPs")]
    ips: Option<Vec<IpAddr>>,
    #[serde(rename = "Tags")]
    tags: Option<Vec<String>>,
    #[serde(rename = "Expired", default)]
    expired: bool,
    #[serde(rename = "ShareeNode", default)]
    shared: bool,
}

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    state: String,
    #[serde(rename = "MagicDNSSuffix")]
    suffix: String,
    #[serde(rename = "Self")]
    this: Node,
    #[serde(rename = "Peer")]
    peers: Option<HashMap<String, Node>>,
    #[serde(rename = "User")]
    users: HashMap<String, User>,
}
#[derive(Deserialize)]
struct User {
    #[serde(rename = "LoginName")]
    login: String,
}

pub struct Target {
    pub host: String,
    pub pc: String,
    pub login: String,
    pub ips: Vec<IpAddr>,
}

fn label(name: &str) -> bool {
    (1..=63).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn name<'a>(node: &'a Node, suffix: &str) -> Option<&'a str> {
    if node.user == 0
        || node.id.is_empty()
        || node.expired
        || node.shared
        || node.tags.as_ref().is_some_and(|t| !t.is_empty())
    {
        return None;
    }
    node.dns
        .trim_end_matches('.')
        .strip_suffix(suffix)?
        .strip_suffix('.')
        .filter(|s| label(s))
}

fn select(st: Status, requested: Option<&str>) -> Result<Target> {
    ensure!(
        st.state == "Running",
        "Open Tailscale on this Mac and connect."
    );
    let suffix = st.suffix.trim_end_matches('.');
    ensure!(
        suffix.strip_suffix(".ts.net").is_some_and(label),
        "Enable MagicDNS on your Tailscale network."
    );
    let mac =
        name(&st.this, suffix).context("Sign in to a personal Tailscale account on this Mac.")?;
    let user = st
        .users
        .get(&st.this.user.to_string())
        .filter(|u| !u.login.is_empty())
        .context("Sign in to Tailscale on this Mac.")?;
    let peers = st.peers.unwrap_or_default();
    let mut choices = peers
        .values()
        .filter(|p| {
            p.os == "windows"
                && p.online
                && p.id != st.this.id
                && p.user == st.this.user
                && requested.is_none_or(|id| id == p.id)
        })
        .filter_map(|p| Some((name(p, suffix)?, p.ips.as_ref().filter(|v| !v.is_empty())?)));
    let (pc, ips) = choices
        .next()
        .context("Connect the Windows PC to your Tailscale account, then try again.")?;
    ensure!(
        choices.next().is_none(),
        "Choose a PC in EMP → Devices → View screen."
    );
    Ok(Target {
        host: format!("{mac}.{suffix}:{PORT}"),
        pc: pc.into(),
        login: user.login.clone(),
        ips: ips.clone(),
    })
}

fn occupied(cfg: &Value) -> bool {
    cfg.as_object().is_some_and(|map| {
        map.iter()
            .any(|(k, v)| k == PORT || k.ends_with(":8444") || occupied(v))
    })
}

fn ts() -> Result<Command> {
    let file = [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/local/bin/tailscale",
    ]
    .into_iter()
    .find(|s| Path::new(s).is_file())
    .context("Install Tailscale on this Mac.")?;
    let mut cmd = Command::new(file);
    cmd.env("TAILSCALE_BE_CLI", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::null());
    Ok(cmd)
}
async fn status(args: &[&str]) -> Result<Vec<u8>> {
    let result = timeout(
        Duration::from_secs(5),
        ts()?.args(args).stdout(Stdio::piped()).output(),
    )
    .await
    .context("Tailscale took too long. Check the connection.")??;
    ensure!(
        result.status.success(),
        "Connect Tailscale on this Mac and try again."
    );
    Ok(result.stdout)
}
async fn config() -> Result<Value> {
    let data = serde_json::from_slice::<Value>(&status(&["serve", "status", "--json"]).await?)?;
    ensure!(
        data.is_object() || data.is_null(),
        "Check the Mac’s Tailscale Serve settings."
    );
    Ok(data)
}

pub async fn find(id: Option<&str>) -> Result<Target> {
    let st = serde_json::from_slice(&status(&["status", "--json"]).await?)
        .context("Check Tailscale on this Mac and try again.")?;
    select(st, id)
}

pub async fn serve(host: &str, addr: &str) -> Result<Child> {
    ensure!(
        !occupied(&config().await?),
        "Port 8444 is in use on this Mac. Close any other EMP Screen window and retry."
    );
    let proxy = format!("http://{addr}");
    let mut child = ts()?.args(["serve", "--https=8444", &proxy]).spawn()?;
    for _ in 0..25 {
        sleep(Duration::from_millis(160)).await;
        if child.try_wait()?.is_some() {
            break;
        }
        let cfg = config().await?;
        if cfg["Foreground"].as_object().is_some_and(|m| {
            m.values().any(|v| {
                v["TCP"][PORT]["HTTPS"] == true
                    && v["Web"][host]["Handlers"]["/"]["Proxy"] == proxy
                    && v["AllowFunnel"][host] != true
            })
        }) && cfg["AllowFunnel"][host] != true
        {
            return Ok(child);
        }
    }
    bail!("Couldn’t start private Tailscale Serve. Check HTTPS and MagicDNS, then retry.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_unique_personal_pc() {
        let mut sample = json!({"BackendState":"Running","MagicDNSSuffix":"test.ts.net",
            "User":{"2":{"LoginName":"sample"}},
            "Self":{"ID":"mac","OS":"macOS","DNSName":"laptop.test.ts.net.","UserID":2,"Online":true},
            "Peer":{"a":{"ID":"one","OS":"windows","DNSName":"pc.test.ts.net.","UserID":2,"Online":true,"TailscaleIPs":["100.80.1.1"]}}
        });
        let pick =
            |s: &Value, id: Option<&str>| select(serde_json::from_value(s.clone()).unwrap(), id);
        assert_eq!(pick(&sample, None).unwrap().host, "laptop.test.ts.net:8444");
        assert!(pick(&sample, Some("other")).is_err());
        for (key, v) in [
            ("OS", json!("linux")),
            ("Online", json!(false)),
            ("Tags", json!(["tag:pc"])),
            ("Expired", json!(true)),
            ("UserID", json!(3)),
            ("ShareeNode", json!(true)),
            ("TailscaleIPs", json!([])),
            ("DNSName", json!("a.b.test.ts.net.")),
            ("DNSName", json!("pc.other.ts.net.")),
        ] {
            let mut bad = sample.clone();
            bad["Peer"]["a"][key] = v;
            assert!(pick(&bad, None).is_err(), "{key}");
        }
        sample["Peer"]["b"] = sample["Peer"]["a"].clone();
        sample["Peer"]["b"]["ID"] = json!("two");
        assert!(pick(&sample, None).is_err());
        assert_eq!(pick(&sample, Some("one")).unwrap().pc, "pc");
    }
    #[test]
    fn respect_existing_services() {
        for s in [
            json!({"TCP":{"8444":{}}}),
            json!({"Foreground":{"id":{"Web":{"pc:8444":{}}}}}),
            json!({"AllowFunnel":{"pc:8444":true}}),
        ] {
            assert!(occupied(&s));
        }
        assert!(!occupied(
            &json!({"TCP":{"443":{}},"Web":{"pc:443":{"Proxy":"http://127.0.0.1:8444"}}})
        ));
    }
}

// Explicit, temporary, same-Mac test of the real Serve TLS and forwarding
// headers. Only the Mac can publish, and Playwright uses generated pictures.
#[cfg(test)]
#[tokio::test]
#[ignore = "requires Tailscale, one online PC, Chrome, Node and Playwright"]
async fn browser_loopback() {
    let data = status(&["status", "--json"]).await.unwrap();
    let st: Status = serde_json::from_slice(&data).unwrap();
    let ips = st.this.ips.clone().unwrap();
    let mut target = select(st, None).unwrap();
    target.ips = ips;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("https://{}", target.host);
    let _child = serve(&target.host, &listener.local_addr().unwrap().to_string())
        .await
        .unwrap();
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            crate::router(
                target,
                tokio::sync::broadcast::channel(128).0,
                crate::control::Pairing::new(),
            ),
        )
        .await
        .unwrap()
    });
    let result = Command::new("node")
        .arg("tests/browser.cjs")
        .env("EMP_SCREEN_LOOPBACK", url)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .await
        .unwrap();
    server.abort();
    assert!(result.success());
}
