// Exercise the real router with an ephemeral local socket and synthetic media.
// No Tailscale, desktop access, or helper binary needed.
use super::*;
use crate::Target;
use futures::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::{
    WebSocketStream, client_async,
    tungstenite::{self, Message as Wire, client::IntoClientRequest},
};

const HOST: &str = "mac.test.ts.net:8444";
async fn client(
    port: u16,
    origin: bool,
    native: bool,
) -> Result<WebSocketStream<TcpStream>, tungstenite::Error> {
    let mut req = format!("ws://{HOST}/control")
        .into_client_request()
        .unwrap();
    let headers = req.headers_mut();
    for (k, v) in [
        ("x-forwarded-proto", "https"),
        ("tailscale-user-login", "test"),
        ("x-forwarded-for", "100.77.1.2"),
    ] {
        headers.insert(k, v.parse().unwrap());
    }
    if native {
        headers.insert("x-emp-control", "1".parse().unwrap());
    }
    if origin {
        headers.insert("origin", format!("https://{HOST}").parse().unwrap());
    }
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    Ok(client_async(req, stream).await?.0)
}

async fn receive(ws: &mut WebSocketStream<TcpStream>) -> Wire {
    timeout(Duration::from_secs(2), ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn helper_needs_pairing_and_fresh_control_selection() {
    let target = Target {
        host: HOST.into(),
        pc: "pc".into(),
        login: "test".into(),
        ips: vec!["100.77.1.2".parse().unwrap()],
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let pairing = Pairing::new();
    let code = pairing.code.clone();
    let (tx, _) = broadcast::channel(32);
    let router = crate::router(target, tx.clone(), pairing);
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    for (origin, native) in [(true, true), (false, false), (true, false)] {
        assert!(
            matches!(client(port,origin,native).await, Err(tungstenite::Error::Http(ref r)) if r.status()==StatusCode::FORBIDDEN)
        );
    }
    let mut bad = client(port, false, true).await.unwrap();
    bad.send(Wire::Text("000000".into())).await.unwrap();
    assert_eq!(receive(&mut bad).await, Wire::Text("invalid".into()));

    let mut pc = client(port, false, true).await.unwrap();
    pc.send(Wire::Text(code.clone().into())).await.unwrap();
    assert_eq!(receive(&mut pc).await, Wire::Text("ready".into()));
    let mut other = client(port, false, true).await.unwrap();
    other.send(Wire::Text(code.clone().into())).await.unwrap();
    assert_eq!(receive(&mut other).await, Wire::Text("busy".into()));
    pc.send(Wire::Binary(
        vec![b'J', 255, 216, 255, 219, 255, 217].into(),
    ))
    .await
    .unwrap();
    assert_eq!(receive(&mut pc).await, Wire::Text("ok".into()));
    let action = |id: u8, kind: u8| {
        let msg = [0, 0, 0, id, kind, 0, 0, 0, 0, 0, 0, 0];
        tx.send(msg).unwrap();
        Wire::Binary(msg[4..].to_vec().into())
    };
    action(2, 1); // Wrong session
    action(1, 4); // Still in Watch
    for kind in [1, 4, 5, 2] {
        let expected = action(1, kind);
        assert_eq!(receive(&mut pc).await, expected);
    }
    action(1, 6); // Back in Watch
    let expected = action(1, 1);
    assert_eq!(receive(&mut pc).await, expected);
    pc.close(None).await.unwrap();
    timeout(Duration::from_secs(2), async {
        while tx.receiver_count() != 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let mut stale = client(port, false, true).await.unwrap();
    stale.send(Wire::Text(code.into())).await.unwrap();
    assert_eq!(receive(&mut stale).await, Wire::Text("invalid".into()));
    server.abort();
}
