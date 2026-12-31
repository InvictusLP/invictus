use std::{net::SocketAddr, time::Duration};

use axum::Router;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

async fn request(address: SocketAddr, method: &str, path: &str) -> (u16, String) {
    timeout(Duration::from_secs(2), async {
        let mut stream = TcpStream::connect(address).await.unwrap();
        stream
            .write_all(
                format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        let (head, body) = response.split_once("\r\n\r\n").unwrap();
        let status = head
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse::<u16>()
            .unwrap();
        (status, body.to_owned())
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "current_thread")]
async fn probe_matches_existing_liveness_without_claiming_readiness_or_webhook() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let serve = tokio::spawn(async {
        axum::serve(listener, invictus_telegram::with_liveness(Router::new()))
            .await
            .unwrap();
    });
    assert_eq!(
        request(address, "GET", "/livez").await,
        (200, String::new())
    );
    assert_eq!(
        request(address, "HEAD", "/livez").await,
        (200, String::new())
    );
    assert_eq!(request(address, "POST", "/livez").await.0, 405);
    assert_eq!(request(address, "GET", "/livez/").await.0, 404);
    assert_eq!(
        request(address, "GET", "/readyz").await,
        (404, String::new())
    );
    assert_eq!(
        request(address, "POST", "/telegram/webhook").await,
        (404, String::new())
    );
    serve.abort();
}
