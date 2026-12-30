//! A real, plain HTTP peer. Only the final socket address and TLS are substituted in tests.
use crate::http::{Client, Error::*, Request};
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

pub async fn peer() -> (Client, TcpListener) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut client = Client::new(1);
    client.server = Some(listener.local_addr().unwrap());
    (client, listener)
}
pub async fn incoming(listener: &TcpListener) -> (TcpStream, String) {
    let (mut socket, _) = listener.accept().await.unwrap();
    let mut data = String::new();
    loop {
        let mut buf = [0; 4096];
        let n = socket.read(&mut buf).await.unwrap();
        assert!(n > 0);
        data.push_str(std::str::from_utf8(&buf[..n]).unwrap());
        if let Some((head, body)) = data.split_once("\r\n\r\n") {
            let len = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .map_or(0, |s| s.parse().unwrap());
            if body.len() >= len {
                return (socket, data);
            }
        }
    }
}
fn get(url: &str) -> Request {
    Request::get(url, &["application/json"])
}

#[tokio::test]
async fn attacks() {
    let (client, listener) = peer().await;
    tokio::spawn(async move {
        loop {
            let (mut socket, data) = incoming(&listener).await;
            let path = data
                .split_whitespace()
                .nth(1)
                .unwrap()
                .split('?')
                .next()
                .unwrap();
            let response = match path {
                "/private" => "302 Found\r\nLocation: https://private.test/",
                "/literal" => "301 Moved\r\nLocation: https://[::ffff:127.0.0.1]/",
                "/downgrade" => "307 Found\r\nLocation: http://other.test/",
                "/loop" => "308 Found\r\nLocation: /loop",
                "/big" => "200 OK\r\nContent-Type: application/json\r\nContent-Length: 9999999",
                "/chunks" => {
                    "200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n2\r\ncd\r\n0"
                }
                "/stall" | "/reset" => {
                    "200 OK\r\nContent-Type: application/json\r\nContent-Length: 3\r\n\r\na"
                }
                "/limit" => "429 Limited\r\nRetry-After: 30\r\n\r\nsecret",
                _ => "200 OK\r\nContent-Type: text/plain",
            };
            let suffix = if response.contains("\r\n\r\n") {
                ""
            } else {
                "\r\n\r\n"
            };
            socket
                .write_all(format!("HTTP/1.1 {response}{suffix}").as_bytes())
                .await
                .unwrap();
            if path == "/stall" {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }
    });
    for (url, err) in [
        ("http://good.test", Scheme),
        ("ipfs://abc", Scheme),
        ("https://a:secret@good.test", Host),
        ("https://2130706433", Host),
        ("https://good.test:8080", Port),
        ("https://mixed.test", BlockedAddress),
        ("https://good.test/private", BlockedAddress),
        ("https://rebind.test/loop", BlockedAddress),
        ("https://good.test/literal", Host),
        ("https://good.test/downgrade", Scheme),
        ("https://good.test/loop", Redirect),
        ("https://good.test/big", TooLarge),
        ("https://good.test/chunks", TooLarge),
        ("https://good.test/secret?key=secret", ContentType),
        ("https://good.test/reset", Network),
        ("https://hang.test/", Timeout),
        ("https://good.test/stall", Timeout),
    ] {
        let mut req = get(url);
        req.max_bytes = 3;
        req.timeout = Duration::from_millis(200);
        let failure = client.guarded_fetch(req).await.err().unwrap();
        assert_eq!(failure, err);
        assert!(!format!("{failure:?} {failure}").contains("secret"));
    }
}

#[tokio::test]
async fn coalesces_once_and_strips_secrets() {
    let (client, listener) = peer().await;
    let server = tokio::spawn(async move {
        let (mut socket, first) = incoming(&listener).await;
        assert!(first.starts_with("POST") && first.contains("authorization: secret"));
        socket
            .write_all(b"HTTP/1.1 307 Found\r\nLocation: https://other.test/\r\n\r\n")
            .await
            .unwrap();
        let (mut socket, next) = incoming(&listener).await;
        assert!(next.starts_with("GET") && !next.contains("secret"));
        socket
            .write_all(b"HTTP/1.1 429 Limited\r\nRetry-After: 30\r\n\r\nsecret")
            .await
            .unwrap();
    });
    let mut req = get("https://rebind.test/secret");
    req.headers.push(("authorization".into(), "secret".into()));
    req.body = Some("secret".into());
    let (a, b, c) = tokio::join!(biased;client.guarded_fetch(req.clone()),client.guarded_fetch(req),client.guarded_fetch(get("https://other.test")));
    let a = a.unwrap();
    assert!(Arc::ptr_eq(&a, &b.unwrap()));
    assert_eq!(a.retry_after_s, Some(30));
    assert!(a.body.is_empty());
    assert_eq!(c.err(), Some(Network));
    server.await.unwrap();
}

#[tokio::test]
async fn keeps_the_start_of_a_refusal_only_when_asked() {
    for (status, asked, kept) in [(400, 0, ""), (400, 6, "reason"), (403, 6, "")] {
        let (client, listener) = peer().await;
        tokio::spawn(async move {
            let (mut socket, _) = incoming(&listener).await;
            let answer = format!("HTTP/1.1 {status} No\r\nContent-Length: 11\r\n\r\nreason long");
            socket.write_all(answer.as_bytes()).await.unwrap();
        });
        let mut req = get("https://good.test/refused");
        req.refusal_bytes = asked;
        let answer = client.guarded_fetch(req).await.unwrap();
        assert_eq!(
            (answer.status, answer.body.as_slice()),
            (status, kept.as_bytes())
        );
    }
}
