//! A native helper connects out from the chosen PC. Only the private pipe
//! from the AppKit window can originate input, never another HTTP request.
use crate::{LIMIT, Message, Result, Room, Shared, WebSocket, one, packet, valid};
use axum::{
    extract::{State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rand::Rng;
use std::{
    io::Read,
    sync::{Mutex, atomic::Ordering},
    time::Duration,
};
use tokio::{
    sync::broadcast,
    time::{Instant, sleep_until, timeout},
};

pub type Actions = broadcast::Sender<[u8; 12]>;

pub struct Pairing {
    code: String,
    attempts: u8,
    generation: u32,
}

impl Pairing {
    pub fn new() -> Self {
        Self {
            code: fresh(),
            attempts: 0,
            generation: 0,
        }
    }
    pub fn announce(&self) -> std::io::Result<()> {
        packet(b'P', self.code.as_bytes())
    }
    fn check(&mut self, code: &str) -> Option<u32> {
        let matched = self.code == code;
        self.attempts += 1;
        if matched || self.attempts >= 5 {
            let old = self.code.clone();
            while self.code == old {
                self.code = fresh();
            }
            self.attempts = 0;
            self.generation = self.generation.wrapping_add(1);
        }
        matched.then_some(self.generation)
    }
}
fn fresh() -> String {
    rand::rng().random_range(100_000..=999_999).to_string()
}

pub fn read_actions(sender: Actions) {
    let mut pipe = std::io::stdin().lock();
    let mut event = [0u8; 12];
    while pipe.read_exact(&mut event).is_ok() {
        // No subscriber in watch-only browser sessions, no queue across connections.
        let _ = sender.send(event);
    }
}

pub async fn download(State(room): State<Shared>, h: HeaderMap) -> Response {
    if !room.allowed(&h) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(path) = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.parent()?.join("Resources/EMP-Control.exe")))
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(bytes) = tokio::fs::read(path).await else {
        return (
            StatusCode::NOT_FOUND,
            "Install the current EMP Screen app on the Mac to download EMP Control.",
        )
            .into_response();
    };
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=EMP-Control.exe",
            ),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response()
}

pub async fn connect(
    State(room): State<Shared>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !room.allowed(&headers)
        || headers.contains_key(header::ORIGIN)
        || one(&headers, "x-emp-control") != Some("1")
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(LIMIT)
        .max_frame_size(LIMIT)
        .on_upgrade(move |mut socket| async move {
            let Ok(Some(Ok(Message::Text(code)))) =
                timeout(Duration::from_secs(5), socket.recv()).await
            else {
                return;
            };
            if room.busy.swap(true, Ordering::AcqRel) {
                let _ = socket.send(Message::Text("busy".into())).await;
                return;
            }
            let session = room.pairing.lock().unwrap().check(&code);
            if let Some(id) = session {
                let _ = stream(socket, room.actions.subscribe(), id).await;
                let _ = packet(b'X', &[]);
            } else {
                let _ = socket.send(Message::Text("invalid".into())).await;
            }
            let _ = room.pairing.lock().unwrap().announce();
            room.busy.store(false, Ordering::Release);
        })
}

async fn stream(
    mut socket: WebSocket,
    mut actions: broadcast::Receiver<[u8; 12]>,
    id: u32,
) -> Result<()> {
    let mut active = false;
    let mut seen_picture = false;
    let mut expires = Instant::now() + Duration::from_secs(8);
    socket.send(Message::Text("ready".into())).await?;
    loop {
        tokio::select! {
            _ = sleep_until(expires) => break,
            frame = socket.recv() => match frame {
                Some(Ok(Message::Binary(frame))) if frame.first() == Some(&b'J') && valid(&frame) => {
                    if !seen_picture {
                        packet(b'N', &id.to_be_bytes())?;
                        seen_picture = true;
                    }
                    packet(b'J', &frame[1..])?;
                    expires = Instant::now() + Duration::from_secs(5);
                    socket.send(Message::Text("ok".into())).await?;
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                _ => break,
            },
            command = actions.recv() => {
                let event = command?; // A lagged queue terminates the connection.
                if !seen_picture || event[..4] != id.to_be_bytes() { continue }
                match event[4] {
                    1 => active = true,
                    2 => active = false,
                    3..=9 if active => {},
                    _ => continue,
                }
                timeout(Duration::from_secs(2), socket.send(Message::Binary(event[4..].to_vec().into()))).await??;
            }
        }
    }
    Ok(())
}

impl Room {
    pub fn new(target: crate::Target, actions: Actions, pairing: Pairing) -> Self {
        Self {
            target,
            busy: false.into(),
            actions,
            pairing: Mutex::new(pairing),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pairing_is_single_use_and_limited() {
        let mut p = Pairing::new();
        let code = p.code.clone();
        assert_eq!(p.check(&code), Some(1));
        assert_eq!(p.attempts, 0);
        for _ in 0..5 {
            assert_eq!(p.check("invalid"), None)
        }
        assert_eq!(p.attempts, 0);
        assert_eq!(p.generation, 2);
        assert_eq!(p.code.len(), 6);
    }
}

#[cfg(test)]
#[path = "control_tests.rs"]
mod protocol;
