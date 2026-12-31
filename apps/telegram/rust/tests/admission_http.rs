#![cfg(feature = "webhook-admission")]

use std::{net::SocketAddr, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::State,
    http::{Request, StatusCode},
    routing::post,
};
use invictus_telegram::{
    admission::Admission,
    command::{Command, command_of},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

const PATH: &str = "/telegram/webhook";
const FIXTURE: &str = "Local_fixture_only_for_test_01234567";
const TOKEN: &str = "X-Telegram-Bot-Api-Secret-Token";
const UPDATE: &str = r#"{"update_id":9,"message":{"from":{"id":7},"chat":{"id":7,"type":"private"},"text":"/status"}}"#;

async fn request(address: SocketAddr, headers: &str, body: &str, length: usize) -> (u16, String) {
    timeout(Duration::from_secs(2), async {
        let mut stream = TcpStream::connect(address).await.unwrap();
        let wire = format!("POST {PATH} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: {length}\r\n{headers}\r\n{body}");
        stream.write_all(wire.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        let (head, body) = response.split_once("\r\n\r\n").unwrap();
        (head.split_whitespace().nth(1).unwrap().parse().unwrap(), body.into())
    })
    .await
    .unwrap()
}

#[test]
fn secret_configuration_is_bounded_and_not_debuggable() {
    assert!(Admission::new(b"short").is_err());
    assert!(Admission::new(&[b'a'; 257]).is_err());
    assert!(Admission::new(&[b','; 32]).is_err());
    assert!(Admission::new(FIXTURE.as_bytes()).is_ok());
}

#[tokio::test]
async fn local_admission_refuses_to_acknowledge_any_unactioned_update() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let admitted = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let observed = admitted.clone();
    let app = Router::new()
        .route(
            PATH,
            post(
                move |State(gate): State<Admission>, request: Request<Body>| {
                    let observed = observed.clone();
                    async move {
                        match gate.admit(request).await {
                            Ok(update) => {
                                if let Some(message) = update.into_text_message() {
                                    assert!(matches!(
                                        command_of(message.text()),
                                        Some(Command::Status)
                                    ));
                                    observed.lock().unwrap().push(message.idempotency_key());
                                }
                                // No processor in this harness: do not claim either update was handled.
                                StatusCode::SERVICE_UNAVAILABLE
                            }
                            Err(status) => status,
                        }
                    }
                },
            ),
        )
        .with_state(Admission::new(FIXTURE.as_bytes()).unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let proper = format!("{TOKEN}: {FIXTURE}\r\nContent-Type: application/json; charset=utf-8\r\n");
    let duplicate = format!("{TOKEN}: {FIXTURE}\r\n{proper}");
    let media_only = "Content-Type: application/json\r\n";
    let wrong = format!("{TOKEN}: not-a-real-token\r\n{media_only}");
    // Declared body bytes are deliberately withheld: these responses must not await body parsing.
    for headers in [media_only, &wrong, &duplicate] {
        assert_eq!(
            request(address, headers, "", 65537).await,
            (401, String::new())
        );
    }
    let wrong_type = format!("{TOKEN}: {FIXTURE}\r\nContent-Type: text/plain\r\n");
    assert_eq!(
        request(address, &wrong_type, UPDATE, UPDATE.len()).await.0,
        415
    );
    let duplicate_type = format!("{proper}Content-Type: application/json\r\n");
    assert_eq!(
        request(address, &duplicate_type, UPDATE, UPDATE.len())
            .await
            .0,
        415
    );
    let wrong_encoding = format!("{proper}Content-Encoding: gzip\r\n");
    assert_eq!(
        request(address, &wrong_encoding, UPDATE, UPDATE.len())
            .await
            .0,
        415
    );
    assert_eq!(request(address, &proper, "{", 1).await.0, 400);
    let mut full = UPDATE.to_owned();
    full.push_str(&" ".repeat(65536 - full.len()));
    assert_eq!(request(address, &proper, &full, full.len()).await.0, 503);
    full.push(' ');
    assert_eq!(request(address, &proper, &full, full.len()).await.0, 413);
    assert_eq!(
        request(address, &proper, UPDATE, UPDATE.len()).await,
        (503, String::new())
    );
    assert_eq!(
        request(address, &proper, "{}", 2).await,
        (503, String::new())
    );
    assert_eq!(
        &*admitted.lock().unwrap(),
        &["telegram-update-9", "telegram-update-9"]
    );
    server.abort();
}
