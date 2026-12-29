use super::*;
use axum::http::{HeaderMap, HeaderValue};
use invictus_console_probes::{SessionHeaders, SessionLimits, touch};

#[tokio::test]
#[ignore = "requires the isolated Console PostgreSQL fixture"]
async fn session_touch_respects_owner_device_expiry_and_revocation() {
    let marker = env::var("INVICTUS_CONSOLE_SESSION_FIXTURE").expect("isolated fixture required");
    assert_eq!(marker.len(), 32);
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_NAME").unwrap(),
        "invictus_public_cohort_fixture"
    );
    assert_eq!(env::var("INVICTUS_CONSOLE_DB_ADDR").unwrap(), "127.0.0.1");
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_USER").unwrap(),
        "invictus_cohort_reader"
    );
    let mut probe = Probe::from_env().unwrap();
    // Connect first, then verify the sacrificial marker before the session touch.
    probe.db.options("-c statement_timeout=1000");
    let (client, driver) = probe.db.connect(probe.tls).await.unwrap();
    let run = tokio::spawn(driver);
    let row = client
        .query_one(
            "SELECT current_setting('invictus.exact_fixture_nonce', true)",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, &str>(0), marker);
    let headers = |lead: char, device: &'static str| {
        let token = format!("{}A", lead.to_string().repeat(42));
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            HeaderValue::from_str(&format!("__Host-console_session={token}")).unwrap(),
        );
        headers.insert(header::USER_AGENT, HeaderValue::from_static(device));
        SessionHeaders::parse(&headers).unwrap()
    };
    let limits = SessionLimits::new(60_000, 120_000).unwrap();
    // Unknown, wrong-device, idle, absolute, explicitly ended, and removed owner all fail closed.
    for (lead, device) in [
        ('Z', "fixture-agent"),
        ('A', "other-device"),
        ('B', "fixture-agent"),
        ('C', "fixture-agent"),
        ('D', "fixture-agent"),
        ('E', "fixture-agent"),
    ] {
        assert!(
            touch(&client, &headers(lead, device), &limits)
                .await
                .unwrap()
                .is_none(),
            "{lead}"
        );
    }
    let actor = touch(&client, &headers('A', "fixture-agent"), &limits)
        .await
        .unwrap()
        .unwrap();
    let _ = actor;
    let touched = client.query_one(
        "SELECT count(*) FROM console.sessions WHERE last_active_at > statement_timestamp() - interval '5 seconds'",
        &[],
    ).await.unwrap();
    // Only A touched; all denied records retain historical times.
    assert_eq!(touched.get::<_, i64>(0), 1);
    run.abort();
}

// This router exists only in the fixture test executable. Do not add it to the probe listener:
// a production reverse proxy must first prove its exact client-address policy.
#[tokio::test]
#[ignore = "requires the isolated Console PostgreSQL fixture"]
async fn identity_http_respects_connected_peer_rate_and_session() {
    use axum::extract::ConnectInfo;
    use invictus_console_probes::{DirectPeerGate, PeerRefusal};
    use std::net::SocketAddr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let marker = env::var("INVICTUS_CONSOLE_SESSION_FIXTURE").expect("isolated fixture required");
    assert_eq!(marker.len(), 32);
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_NAME").unwrap(),
        "invictus_public_cohort_fixture"
    );
    assert_eq!(env::var("INVICTUS_CONSOLE_DB_ADDR").unwrap(), "127.0.0.1");
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_USER").unwrap(),
        "invictus_cohort_reader"
    );
    let mut probe = Probe::from_env().unwrap();
    probe.db.options("-c statement_timeout=1000");
    let (client, driver) = probe.db.connect(probe.tls).await.unwrap();
    let driver = tokio::spawn(driver);
    let row = client
        .query_one(
            "SELECT current_setting('invictus.exact_fixture_nonce', true)",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, &str>(0), marker);

    // Test-native admission sequence; User-Agent never confers identity by itself.
    struct Identity {
        gate: DirectPeerGate,
        client: Arc<tokio_postgres::Client>,
    }
    async fn me(
        ConnectInfo(peer): ConnectInfo<SocketAddr>,
        State(state): State<Arc<Identity>>,
        headers: HeaderMap,
    ) -> Response {
        let status = |code: StatusCode| code.into_response();
        match state.gate.admit(peer) {
            Ok(()) => {}
            Err(PeerRefusal::Forbidden) => return status(StatusCode::FORBIDDEN),
            Err(PeerRefusal::RateLimited) => return status(StatusCode::TOO_MANY_REQUESTS),
            Err(PeerRefusal::Unavailable) => return status(StatusCode::SERVICE_UNAVAILABLE),
        }
        let Some(headers) = SessionHeaders::parse(&headers) else {
            return status(StatusCode::UNAUTHORIZED);
        };
        let limits = SessionLimits::new(60_000, 120_000).unwrap();
        match timeout(DEADLINE, touch(&state.client, &headers, &limits)).await {
            Ok(Ok(Some(user))) => Json(user).into_response(),
            Ok(Ok(None)) => status(StatusCode::UNAUTHORIZED),
            _ => status(StatusCode::SERVICE_UNAVAILABLE),
        }
    }

    let client = Arc::new(client);
    let run = |gate| {
        let app = Router::new()
            .route("/me", get(me))
            .with_state(Arc::new(Identity {
                gate,
                client: client.clone(),
            }))
            .layer(middleware::from_fn(protected_headers));
        async move {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let run = tokio::spawn(async move {
                axum::serve(
                    listener,
                    app.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
                .unwrap();
            });
            (address, run)
        }
    };

    async fn exchange(addr: SocketAddr, fields: &str) -> String {
        timeout(DEADLINE, async {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            let request =
                format!("GET /me HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n{fields}\r\n");
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut bytes = Vec::new();
            stream.read_to_end(&mut bytes).await.unwrap();
            let response = String::from_utf8(bytes).unwrap();
            assert!(response.contains("\r\ncache-control: no-store\r\n"));
            response
        })
        .await
        .unwrap()
    }
    let token = "A".repeat(43);
    let fields = format!("Cookie: __Host-console_session={token}\r\nUser-Agent: fixture-agent\r\n");
    let (deny, denied) = run(DirectPeerGate::new(&[], 4).unwrap()).await;
    let result = exchange(deny, &format!("{fields}X-Forwarded-For: 127.0.0.1\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 403 "));
    assert!(!result.contains("fixture@example.invalid"));
    denied.abort();

    let (allow, listener) =
        run(DirectPeerGate::new(&[Ipv4Addr::LOCALHOST.into()], 3).unwrap()).await;
    assert!(
        exchange(allow, "User-Agent: fixture-agent\r\n")
            .await
            .starts_with("HTTP/1.1 401 ")
    );
    assert!(
        exchange(
            allow,
            &format!("Cookie: __Host-console_session={token}\r\nUser-Agent: wrong-device\r\n")
        )
        .await
        .starts_with("HTTP/1.1 401 ")
    );
    let response = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.25\r\n")).await;
    assert!(response.starts_with("HTTP/1.1 200 "));
    assert!(
        response
            .ends_with(r#"{"name":"Fixture","login":"fixture@example.invalid","role":"operator"}"#)
    );
    let result = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.12\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 429 "));
    assert!(!result.contains("fixture@example.invalid"));
    listener.abort();
    driver.abort();
}

#[tokio::test]
#[ignore = "requires the isolated Console PostgreSQL fixture"]
async fn maintainers_http_respects_connected_peer_rate_and_session() {
    use axum::extract::ConnectInfo;
    use invictus_console_probes::{DirectPeerGate, PeerRefusal, list_maintainers};
    use std::net::SocketAddr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let marker = env::var("INVICTUS_CONSOLE_SESSION_FIXTURE").expect("isolated fixture required");
    assert_eq!(marker.len(), 32);
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_NAME").unwrap(),
        "invictus_public_cohort_fixture"
    );
    assert_eq!(env::var("INVICTUS_CONSOLE_DB_ADDR").unwrap(), "127.0.0.1");
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_USER").unwrap(),
        "invictus_cohort_reader"
    );
    let mut probe = Probe::from_env().unwrap();
    probe.db.options("-c statement_timeout=1000");
    let (client, driver) = probe.db.connect(probe.tls).await.unwrap();
    let driver = tokio::spawn(driver);
    let row = client
        .query_one(
            "SELECT current_setting('invictus.exact_fixture_nonce', true)",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, &str>(0), marker);

    // Test-native admission sequence; User-Agent never confers identity by itself.
    struct Identity {
        gate: DirectPeerGate,
        client: Arc<tokio::sync::Mutex<tokio_postgres::Client>>,
    }
    async fn maintainers(
        ConnectInfo(peer): ConnectInfo<SocketAddr>,
        State(state): State<Arc<Identity>>,
        headers: HeaderMap,
    ) -> Response {
        let status = |code: StatusCode| code.into_response();
        match state.gate.admit(peer) {
            Ok(()) => {}
            Err(PeerRefusal::Forbidden) => return status(StatusCode::FORBIDDEN),
            Err(PeerRefusal::RateLimited) => return status(StatusCode::TOO_MANY_REQUESTS),
            Err(PeerRefusal::Unavailable) => return status(StatusCode::SERVICE_UNAVAILABLE),
        }
        let Some(headers) = SessionHeaders::parse(&headers) else {
            return status(StatusCode::UNAUTHORIZED);
        };
        let limits = SessionLimits::new(60_000, 120_000).unwrap();
        match timeout(DEADLINE, async {
            let mut client = state.client.lock().await;
            list_maintainers(&mut client, &headers, &limits).await
        })
        .await
        {
            Ok(Ok(Some(user))) => Json(user).into_response(),
            Ok(Ok(None)) => status(StatusCode::UNAUTHORIZED),
            _ => status(StatusCode::SERVICE_UNAVAILABLE),
        }
    }

    let client = Arc::new(tokio::sync::Mutex::new(client));
    let run = |gate| {
        let app = Router::new()
            .route("/maintainers", get(maintainers))
            .with_state(Arc::new(Identity {
                gate,
                client: client.clone(),
            }))
            .layer(middleware::from_fn(protected_headers));
        async move {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let run = tokio::spawn(async move {
                axum::serve(
                    listener,
                    app.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
                .unwrap();
            });
            (address, run)
        }
    };

    async fn exchange(addr: SocketAddr, fields: &str) -> String {
        timeout(DEADLINE, async {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            let request = format!(
                "GET /maintainers HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n{fields}\r\n"
            );
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut bytes = Vec::new();
            stream.read_to_end(&mut bytes).await.unwrap();
            let response = String::from_utf8(bytes).unwrap();
            assert!(response.contains("\r\ncache-control: no-store\r\n"));
            response
        })
        .await
        .unwrap()
    }
    let token = "A".repeat(43);
    let fields = format!("Cookie: __Host-console_session={token}\r\nUser-Agent: fixture-agent\r\n");
    let (deny, denied) = run(DirectPeerGate::new(&[], 4).unwrap()).await;
    let result = exchange(deny, &format!("{fields}X-Forwarded-For: 127.0.0.1\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 403 "));
    assert!(!result.contains("fixture@example.invalid"));
    denied.abort();

    let (allow, listener) =
        run(DirectPeerGate::new(&[Ipv4Addr::LOCALHOST.into()], 3).unwrap()).await;
    assert!(
        exchange(allow, "User-Agent: fixture-agent\r\n")
            .await
            .starts_with("HTTP/1.1 401 ")
    );
    assert!(
        exchange(
            allow,
            &format!("Cookie: __Host-console_session={token}\r\nUser-Agent: wrong-device\r\n")
        )
        .await
        .starts_with("HTTP/1.1 401 ")
    );
    let response = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.25\r\n")).await;
    if env::var("INVICTUS_CONSOLE_ROSTER_DENIED").as_deref() == Ok("1") {
        assert!(response.starts_with("HTTP/1.1 503 "));
        assert!(!response.contains("fixture@example.invalid"));
        assert!(!response.contains("\"items\""));
        listener.abort();
        driver.abort();
        return;
    }
    assert!(response.starts_with("HTTP/1.1 200 "));
    let body = response.split_once("\r\n\r\n").unwrap().1;
    let active = r#"{"id":"00000000-0000-7000-8000-000000000001","name":"Fixture","login":"fixture@example.invalid","role":"operator","passkeys":1,"sessions":3,"removedAt":null}"#;
    assert!(body.starts_with(&format!("{{\"items\":[{active},")));
    assert!(body.contains(r#""name":"Removed","login":"removed@example.invalid","role":"viewer","passkeys":0,"sessions":1,"removedAt":""#));
    assert!(!body.contains("token_hash"));
    let result = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.12\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 429 "));
    assert!(!result.contains("fixture@example.invalid"));
    listener.abort();
    driver.abort();
}

#[tokio::test]
#[ignore = "requires the isolated Console PostgreSQL fixture"]
async fn overview_http_respects_connected_peer_rate_and_session() {
    use axum::extract::ConnectInfo;
    use invictus_console_probes::{DirectPeerGate, PeerRefusal, read_overview};
    use std::net::SocketAddr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let marker = env::var("INVICTUS_CONSOLE_SESSION_FIXTURE").expect("isolated fixture required");
    assert_eq!(marker.len(), 32);
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_NAME").unwrap(),
        "invictus_public_cohort_fixture"
    );
    assert_eq!(env::var("INVICTUS_CONSOLE_DB_ADDR").unwrap(), "127.0.0.1");
    assert_eq!(
        env::var("INVICTUS_CONSOLE_DB_USER").unwrap(),
        "invictus_cohort_reader"
    );
    let mut probe = Probe::from_env().unwrap();
    probe.db.options("-c statement_timeout=1000");
    let (client, driver) = probe.db.connect(probe.tls).await.unwrap();
    let driver = tokio::spawn(driver);
    let row = client
        .query_one(
            "SELECT current_setting('invictus.exact_fixture_nonce', true)",
            &[],
        )
        .await
        .unwrap();
    assert_eq!(row.get::<_, &str>(0), marker);

    // Test-native admission sequence; User-Agent never confers identity by itself.
    struct Identity {
        gate: DirectPeerGate,
        client: Arc<tokio::sync::Mutex<tokio_postgres::Client>>,
    }
    async fn maintainers(
        ConnectInfo(peer): ConnectInfo<SocketAddr>,
        State(state): State<Arc<Identity>>,
        headers: HeaderMap,
    ) -> Response {
        let status = |code: StatusCode| code.into_response();
        match state.gate.admit(peer) {
            Ok(()) => {}
            Err(PeerRefusal::Forbidden) => return status(StatusCode::FORBIDDEN),
            Err(PeerRefusal::RateLimited) => return status(StatusCode::TOO_MANY_REQUESTS),
            Err(PeerRefusal::Unavailable) => return status(StatusCode::SERVICE_UNAVAILABLE),
        }
        let Some(headers) = SessionHeaders::parse(&headers) else {
            return status(StatusCode::UNAUTHORIZED);
        };
        let limits = SessionLimits::new(60_000, 120_000).unwrap();
        match timeout(DEADLINE, async {
            let mut client = state.client.lock().await;
            read_overview(&mut client, &headers, &limits).await
        })
        .await
        {
            Ok(Ok(Some(user))) => Json(user).into_response(),
            Ok(Ok(None)) => status(StatusCode::UNAUTHORIZED),
            _ => status(StatusCode::SERVICE_UNAVAILABLE),
        }
    }

    let client = Arc::new(tokio::sync::Mutex::new(client));
    let run = |gate| {
        let app = Router::new()
            .route("/overview", get(maintainers))
            .with_state(Arc::new(Identity {
                gate,
                client: client.clone(),
            }))
            .layer(middleware::from_fn(protected_headers));
        async move {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let run = tokio::spawn(async move {
                axum::serve(
                    listener,
                    app.into_make_service_with_connect_info::<SocketAddr>(),
                )
                .await
                .unwrap();
            });
            (address, run)
        }
    };

    async fn exchange(addr: SocketAddr, fields: &str) -> String {
        timeout(DEADLINE, async {
            let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
            let request = format!(
                "GET /overview HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n{fields}\r\n"
            );
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut bytes = Vec::new();
            stream.read_to_end(&mut bytes).await.unwrap();
            let response = String::from_utf8(bytes).unwrap();
            assert!(response.contains("\r\ncache-control: no-store\r\n"));
            response
        })
        .await
        .unwrap()
    }
    let token = "A".repeat(43);
    let fields = format!("Cookie: __Host-console_session={token}\r\nUser-Agent: fixture-agent\r\n");
    let (deny, denied) = run(DirectPeerGate::new(&[], 4).unwrap()).await;
    let result = exchange(deny, &format!("{fields}X-Forwarded-For: 127.0.0.1\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 403 "));
    assert!(!result.contains("fixture@example.invalid"));
    denied.abort();

    let (allow, listener) =
        run(DirectPeerGate::new(&[Ipv4Addr::LOCALHOST.into()], 3).unwrap()).await;
    assert!(
        exchange(allow, "User-Agent: fixture-agent\r\n")
            .await
            .starts_with("HTTP/1.1 401 ")
    );
    assert!(
        exchange(
            allow,
            &format!("Cookie: __Host-console_session={token}\r\nUser-Agent: wrong-device\r\n")
        )
        .await
        .starts_with("HTTP/1.1 401 ")
    );
    let response = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.25\r\n")).await;
    if env::var("INVICTUS_CONSOLE_OVERVIEW_DENIED").as_deref() == Ok("1") {
        assert!(response.starts_with("HTTP/1.1 503 "));
        assert!(!response.contains("fixture@example.invalid"));
        assert!(!response.contains("\"openSuspensions\""));
        listener.abort();
        driver.abort();
        return;
    }
    assert!(response.starts_with("HTTP/1.1 200 "));
    let body = response.split_once("\r\n\r\n").unwrap().1;
    let expected = if env::var("INVICTUS_CONSOLE_OVERVIEW_ZERO").as_deref() == Ok("1") {
        0
    } else {
        1
    };
    assert!(body.starts_with(r#"{"asOf":""#));
    assert!(body.ends_with(&format!(",\"openSuspensions\":{expected},\"uncheckedHooks\":{expected},\"activeInvitations\":{expected},\"activeBans\":{expected},\"activeBanners\":{expected}}}")));
    assert!(!body.contains("token_hash"));
    let result = exchange(allow, &format!("{fields}X-Forwarded-For: 203.0.113.12\r\n")).await;
    assert!(result.starts_with("HTTP/1.1 429 "));
    assert!(!result.contains("fixture@example.invalid"));
    listener.abort();
    driver.abort();
}
