//! A browser can only publish. There is no network endpoint to watch a
//! screen. Media goes to the parent window through its private stdout pipe.
mod control;
mod network;

use anyhow::{Result, bail};
use axum::{
    Router,
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use network::Target;
use serde_json::json;
use std::{
    io::Write,
    net::IpAddr,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{net::TcpListener, sync::oneshot, time::timeout};

struct Room {
    target: Target,
    busy: AtomicBool,
    pairing: std::sync::Mutex<control::Pairing>,
    actions: control::Actions,
}
type Shared = Arc<Room>;
const LIMIT: usize = 4 * 1024 * 1024;

fn one<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

impl Room {
    fn allowed(&self, h: &HeaderMap) -> bool {
        one(h, "host") == Some(self.target.host.as_str())
            && one(h, "x-forwarded-proto") == Some("https")
            && one(h, "tailscale-user-login")
                .is_some_and(|v| v.eq_ignore_ascii_case(&self.target.login))
            && one(h, "x-forwarded-for")
                .and_then(|ip| ip.parse::<IpAddr>().ok())
                .is_some_and(|ip| self.target.ips.contains(&ip))
    }
    fn origin(&self) -> String {
        format!("https://{}", self.target.host)
    }
}

fn asset(room: &Room, headers: HeaderMap, mime: &str, content: &'static str) -> Response {
    if !room.allowed(&headers) {
        return (
            StatusCode::FORBIDDEN,
            "Open this link on the Windows PC selected on your Mac.",
        )
            .into_response();
    }
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src wss://{}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        room.target.host
    );
    (
        [
            (header::CONTENT_TYPE.as_str(), mime),
            ("cache-control", "no-store"),
            ("referrer-policy", "no-referrer"),
            ("x-content-type-options", "nosniff"),
            ("x-frame-options", "DENY"),
            (
                "permissions-policy",
                "camera=(), microphone=(), display-capture=(self)",
            ),
            ("content-security-policy", &csp),
        ],
        content,
    )
        .into_response()
}

fn router(target: Target, actions: control::Actions, pairing: control::Pairing) -> Router {
    Router::new()
        .route(
            "/",
            get(|State(r): State<Shared>, h: HeaderMap| async move {
                asset(
                    &r,
                    h,
                    "text/html; charset=utf-8",
                    include_str!("../web/index.html"),
                )
            }),
        )
        .route(
            "/share.js",
            get(|State(r): State<Shared>, h: HeaderMap| async move {
                asset(
                    &r,
                    h,
                    "text/javascript; charset=utf-8",
                    include_str!("../web/share.js"),
                )
            }),
        )
        .route(
            "/style.css",
            get(|State(r): State<Shared>, h: HeaderMap| async move {
                asset(
                    &r,
                    h,
                    "text/css; charset=utf-8",
                    include_str!("../web/style.css"),
                )
            }),
        )
        .route("/send", get(publish))
        .route("/control", get(control::connect))
        .route("/EMP-Control.exe", get(control::download))
        .with_state(Arc::new(Room::new(target, actions, pairing)))
}

async fn publish(State(room): State<Shared>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if !room.allowed(&headers) || one(&headers, "origin") != Some(&room.origin()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(LIMIT)
        .max_frame_size(LIMIT)
        .on_upgrade(move |mut socket| async move {
            if room.busy.swap(true, Ordering::AcqRel) {
                let _ = socket.send(Message::Text("busy".into())).await;
                return;
            }
            let _ = stream(socket).await;
            let _ = packet(b'X', &[]);
            room.busy.store(false, Ordering::Release);
        })
}

// Every record is length-prefixed (32-bit network order, including the kind).
// Only locally generated messages can describe the destination or show errors.
fn packet(kind: u8, data: &[u8]) -> std::io::Result<()> {
    #[cfg(test)]
    let mut out = std::io::sink();
    #[cfg(not(test))]
    let mut out = std::io::stdout().lock();
    out.write_all(&((data.len() + 1) as u32).to_be_bytes())?;
    out.write_all(&[kind])?;
    out.write_all(data)?;
    out.flush()
}
fn valid(frame: &[u8]) -> bool {
    match frame.split_first() {
        Some((b'J', jpg)) => jpg.starts_with(&[255, 216, 255]) && jpg.ends_with(&[255, 217]),
        Some((b'A', config)) if (11..=4096).contains(&config.len()) => {
            let w = u16::from_be_bytes([config[0], config[1]]);
            let h = u16::from_be_bytes([config[2], config[3]]);
            (1..=2560).contains(&w) && (1..=1440).contains(&h) && config[4] == 1
        }
        Some((b'K' | b'D', avc)) => avc.len() > 4,
        _ => false,
    }
}

async fn stream(mut socket: WebSocket) -> Result<()> {
    socket.send(Message::Text("ready".into())).await?;
    loop {
        // Browsers throttle JavaScript timers on hidden tabs. A protocol
        // ping still works when the desktop is static and the tab is hidden.
        let incoming = match timeout(Duration::from_secs(6), socket.recv()).await {
            Ok(msg) => msg,
            Err(_) => {
                socket.send(Message::Ping(Default::default())).await?;
                timeout(Duration::from_secs(8), socket.recv()).await?
            }
        };
        match incoming {
            Some(Ok(Message::Binary(frame))) if valid(&frame) => {
                packet(frame[0], &frame[1..])?;
                socket.send(Message::Text("ok".into())).await?;
            }
            Some(Ok(Message::Pong(_))) => {
                socket.send(Message::Text("alive".into())).await?;
            }
            Some(Ok(Message::Ping(_))) => continue,
            _ => break,
        }
    }
    Ok(())
}

async fn receive(actions: control::Actions) -> Result<()> {
    let id = std::env::args().nth(1);
    let pc = network::find(id.as_deref()).await?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let mut child = network::serve(&pc.host, &listener.local_addr()?.to_string()).await?;
    packet(
        b'R',
        json!({"url":format!("https://{}",pc.host),"pc":pc.pc})
            .to_string()
            .as_bytes(),
    )?;
    let pairing = control::Pairing::new();
    pairing.announce()?;
    tokio::select! {
        _=child.wait()=>bail!("Tailscale Serve stopped. Reconnect both computers, then try again."),
        result=axum::serve(listener,router(pc, actions, pairing))=>result?,
    }
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    // EOF also closes the Serve process if the viewer crashes.
    let (closed, exit) = oneshot::channel();
    let (actions, _) = tokio::sync::broadcast::channel(128);
    let pipe = actions.clone();
    std::thread::spawn(move || {
        control::read_actions(pipe);
        let _ = closed.send(());
    });
    tokio::select! {
        _=exit=>{},
        result=receive(actions)=>if let Err(e)=result { let _=packet(b'E',e.to_string().as_bytes()); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn require_pc_and_identity() {
        let r = Room {
            target: Target {
                host: "mac.example.ts.net:8444".into(),
                login: "test".into(),
                ips: vec!["100.64.1.2".parse().unwrap()],
                pc: "pc".into(),
            },
            busy: AtomicBool::new(false),
            pairing: std::sync::Mutex::new(control::Pairing::new()),
            actions: tokio::sync::broadcast::channel(128).0,
        };
        let mut good = HeaderMap::new();
        for (key, value) in [
            ("host", "mac.example.ts.net:8444"),
            ("x-forwarded-proto", "https"),
            ("tailscale-user-login", "TEST"),
            ("x-forwarded-for", "100.64.1.2"),
        ] {
            good.insert(key, HeaderValue::from_static(value));
        }
        assert!(r.allowed(&good));
        for key in good.keys() {
            let mut bad = good.clone();
            bad.remove(key);
            assert!(!r.allowed(&bad));
            bad.insert(key, HeaderValue::from_static("other"));
            assert!(!r.allowed(&bad));
            bad.append(key, good[key].clone());
            assert!(!r.allowed(&bad));
        }
    }
    #[test]
    fn reject_control_messages() {
        for s in [
            b"".as_slice(),
            b"R",
            b"Eerror",
            b"X",
            b"A",
            b"Jabc",
            b"Done",
        ] {
            assert!(!valid(s));
        }
        assert!(valid(&[b'J', 255, 216, 255, 219, 255, 217]));
    }
}
