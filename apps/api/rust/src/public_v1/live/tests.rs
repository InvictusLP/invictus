use super::*;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::net::{IpAddr, Ipv4Addr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

async fn connect(address: std::net::SocketAddr, origin: &str) -> (TcpStream, String) {
    let mut peer = TcpStream::connect(address).await.unwrap();
    let mut nonce = [0u8; 16];
    SystemRandom::new().fill(&mut nonce).unwrap();
    let request = format!(
        "GET /v1/live HTTP/1.1\r\nHost: localhost\r\nOrigin: {origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {}\r\n\r\n",
        STANDARD.encode(nonce)
    );
    peer.write_all(request.as_bytes()).await.unwrap();
    let mut header = vec![];
    while !header.ends_with(b"\r\n\r\n") {
        assert!(header.len() < 4096);
        header.push(peer.read_u8().await.unwrap());
    }
    (peer, String::from_utf8(header).unwrap())
}
async fn receive(peer: &mut TcpStream) -> Value {
    assert_eq!(peer.read_u8().await.unwrap(), 0x81);
    let len = match peer.read_u8().await.unwrap() {
        126 => usize::from(peer.read_u16().await.unwrap()),
        n if n < 126 => n.into(),
        _ => panic!("unexpected length"),
    };
    let mut body = vec![0; len];
    peer.read_exact(&mut body).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

#[tokio::test]
async fn runtime_route_checks_origin_and_greets_the_browser() {
    use crate::public_v1::{Store, routes, serve, web_origin};
    let hub = Arc::new(Hub::default());
    hub.ready.store(true, Ordering::Release);
    let pool =
        sqlx::PgPool::connect_lazy_with(sqlx::postgres::PgConnectOptions::new_without_pgpass());
    let web = "https://app.invictus.test";
    let app = serve(
        routes(),
        Store::Sqlx(pool),
        Arc::default(),
        web_origin(web).unwrap(),
        None,
    )
    .unwrap()
    .layer(Extension(hub))
    .layer(Extension(Client(Ipv4Addr::LOCALHOST.into())));
    let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let addr = server.local_addr().unwrap();
    let task = tokio::spawn(async move { axum::serve(server, app).await.unwrap() });
    assert!(
        connect(addr, "https://other.invalid")
            .await
            .1
            .starts_with("HTTP/1.1 403")
    );
    let (mut peer, header) = connect(addr, web).await;
    assert!(header.starts_with("HTTP/1.1 101"), "{header}");
    assert_eq!(receive(&mut peer).await, json!({"type":"hello"}));
    task.abort();
}

// Measures the last leg only, with the committed view already in memory.
#[tokio::test]
async fn local_invalidation_to_websocket_p95() {
    let hub = Arc::new(Hub::default());
    let feed = hub.feed(7, "base", "1m", 60).unwrap();
    let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let addr = server.local_addr().unwrap();
    let settings = Settings::default().now();
    let ms = settings.live.tick_ms;
    let app = axum::Router::new().route(
        "/v1/live",
        axum::routing::get(move |ws: WebSocketUpgrade| async move {
            ws.on_upgrade(move |mut socket| async move {
                let mut s = Subscription {
                    feed,
                    visible: true,
                    generation: 1,
                    revision: 0,
                    last: None,
                };
                let mut timer = interval(Duration::from_millis(ms));
                loop {
                    timer.tick().await;
                    let generation = s.feed.generation();
                    if generation == s.generation {
                        continue;
                    }
                    s.generation = generation;
                    let view = json!({"swaps":[],"liquidityRevision":generation});
                    let frame = s
                        .frame(
                            "pool/base/uniswap/v3/base/0x4c36388be6f416a29c8d8eee81c771ce6be14b18",
                            Arc::new(view),
                            1,
                        )
                        .unwrap();
                    if send(
                        &mut socket,
                        Message::Text(frame.to_string().into()),
                        &settings.live,
                    )
                    .await
                    .is_err()
                        || s.revision == 40
                    {
                        break;
                    }
                }
            })
        }),
    );
    let task = tokio::spawn(async move { axum::serve(server, app).await.unwrap() });
    let (mut peer, _) = connect(addr, "https://app.invictus.test").await;
    let mut samples = vec![];
    for revision in 1..=40 {
        let start = Instant::now();
        hub.invalidate(7);
        let got = timeout(Duration::from_secs(3), receive(&mut peer))
            .await
            .unwrap();
        samples.push(start.elapsed());
        assert_eq!(got["revision"], revision);
    }
    task.abort();
    samples.sort_unstable();
    println!(
        "local invalidation to socket p95 {:?} (40 samples, {ms} ms tick)",
        samples[37]
    );
    assert!(samples[37] < Duration::from_millis(ms + 500));
}

#[test]
fn account_and_address_caps_release_on_drop() {
    let settings = Settings::default().now();
    let limits = &settings.live;
    let hub = Arc::new(Hub::default());
    let ip = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let other = IpAddr::V4(Ipv4Addr::UNSPECIFIED);
    let account = Some("a".to_owned());
    let mut held = (0..limits.max_sockets_per_caller)
        .map(|_| hub.reserve(ip, account.clone(), limits).unwrap())
        .collect::<Vec<_>>();
    assert!(hub.reserve(ip, None, limits).is_none());
    assert!(hub.reserve(other, account.clone(), limits).is_none());
    held.pop();
    assert!(hub.reserve(other, account, limits).is_some());
}
#[test]
fn newest_per_key_and_rollback_resnapshot() {
    let hub = Hub::default();
    let feed = hub.feed(1, "base", "1m", 60).unwrap();
    let second = hub.feed(1, "base", "1m", 60).unwrap();
    let other = hub.feed(2, "base", "1m", 60).unwrap();
    assert!(Arc::ptr_eq(&feed, &second));
    let mut s = Subscription {
        feed,
        visible: true,
        generation: 0,
        revision: 0,
        last: None,
    };
    let start = Arc::new(json!({"swaps":[{"id":"1-1"}]}));
    assert_eq!(
        s.frame("pool", start.clone(), 1).unwrap()["type"],
        "snapshot"
    );
    for _ in 0..1000 {
        hub.invalidate(1);
    }
    assert_eq!(second.generation(), 1001);
    assert_eq!(other.generation(), 1);
    let next = Arc::new(json!({"swaps":[{"id":"2-1"},{"id":"1-1"}]}));
    let delta = s.frame("pool", next.clone(), 2).unwrap();
    assert_eq!(delta["revision"], 2);
    assert_eq!(delta["swaps"], json!([{"id":"2-1"}]));
    assert!(s.frame("pool", next, 3).is_none());
    assert_eq!(s.frame("pool", start, 4).unwrap()["type"], "snapshot");
}
