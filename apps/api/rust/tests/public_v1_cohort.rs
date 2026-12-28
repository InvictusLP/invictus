#![cfg(feature = "public-v1")]
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use invictus_api::public_v1::{Settings, router};
use serde_json::Value;
use sqlx::{
    Connection, PgConnection,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{net::Ipv4Addr, time::Duration};
use tower::ServiceExt;

const DB: &str = "invictus_public_cohort_fixture";
const READER: &str = "invictus_cohort_reader";

fn options(role: &str, port: u16) -> PgConnectOptions {
    PgConnectOptions::new_without_pgpass()
        .host("127.0.0.1")
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(port)
        .database(DB)
        .username(role)
        .ssl_mode(PgSslMode::Disable)
}

async fn reply(app: &Router, path: &str, code: StatusCode) -> Value {
    let request = Request::get(path)
        .header(header::IF_NONE_MATCH, "\"previous-untrusted-body\"")
        .body(Body::empty())
        .unwrap();
    let (head, body) = app.clone().oneshot(request).await.unwrap().into_parts();
    assert_eq!(head.status, code, "{path}");
    assert_eq!(head.headers[header::CACHE_CONTROL], "no-store");
    assert!(!head.headers.contains_key(header::ETAG));
    assert_eq!(
        head.headers[header::CONTENT_TYPE],
        if code.is_success() {
            "application/json"
        } else {
            "application/problem+json"
        }
    );
    let data = to_bytes(body, 128 * 1024).await.unwrap();
    serde_json::from_slice(&data).unwrap()
}

#[tokio::test]
#[ignore = "isolated PostgreSQL 17.12 plus exact public route fixture with read-only role"]
async fn network_and_fx_share_only_one_rust_router_but_fail_independently() {
    assert!(!std::env::vars_os().any(|(key, _)| key.to_string_lossy().starts_with("PG")));
    let port: u16 = std::env::var("INVICTUS_PUBLIC_COHORT_TEST_PORT")
        .unwrap()
        .parse()
        .unwrap();
    assert!(port > 1024);
    let mut admin = PgConnection::connect_with(&options("cohort_fixture_admin", port))
        .await
        .unwrap();
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(options(READER, port))
        .await
        .unwrap();
    let fixture: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2 AND session_user=$2
          AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
          AND current_setting('server_version_num')='170012'
          AND current_setting('invictus.public_cohort_fixture',true)='detached-rust-v1-network-fx'
          AND NOT has_table_privilege(current_user,'asset.fiat_rates','INSERT')
          AND NOT has_table_privilege(current_user,'network.heads','UPDATE')",
    )
    .bind(DB)
    .bind(READER)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(fixture, "fixture-only credentials/scope");
    assert!(Settings::new(0, 7200).is_none());
    assert!(Settings::new(120, 0).is_none());
    let app = router(pool, Settings::default());
    for (method, path, expected) in [
        ("GET", "/v1/me", StatusCode::NOT_FOUND),
        ("GET", "/v1/pools", StatusCode::NOT_FOUND),
        ("POST", "/v1/rates", StatusCode::METHOD_NOT_ALLOWED),
        ("POST", "/v1/network", StatusCode::METHOD_NOT_ALLOWED),
    ] {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            app.clone().oneshot(request).await.unwrap().status(),
            expected,
            "{path}"
        );
    }
    let net = reply(&app, "/v1/network", StatusCode::OK).await;
    let fx = reply(&app, "/v1/rates", StatusCode::OK).await;
    assert_eq!(net["chains"][0]["chain"], "base");
    assert_eq!(net["chains"][0]["gasUsd"]["status"], "exact");
    assert_eq!(net["chains"][0]["gasUsd"]["value"], "0");
    assert!(
        !net["chains"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["chain"] == "bsc")
    );
    assert_eq!(fx["rates"][0]["perUsd"]["value"], "0.92000");
    assert_eq!(fx["rates"][0]["perUsd"]["status"], "exact");
    assert_eq!(fx["rates"][1]["perUsd"]["status"], "stale");
    assert_eq!(fx["rates"].as_array().unwrap().len(), 2);
    assert!(fx["source"].is_null());
    println!("COHORT_NETWORK {net}");
    println!("COHORT_FX {fx}");

    sqlx::raw_sql("REVOKE SELECT ON asset.fiat_rates FROM invictus_cohort_reader;
                    UPDATE network.heads SET swap_gas_usd=7.500,updated_at=statement_timestamp() WHERE chain_no=1;")
        .execute(&mut admin).await.unwrap();
    assert_eq!(
        reply(&app, "/v1/rates", StatusCode::SERVICE_UNAVAILABLE).await["code"],
        "unavailable"
    );
    let net = reply(&app, "/v1/network", StatusCode::OK).await;
    assert_eq!(net["chains"][0]["gasUsd"]["value"], "7.500");

    sqlx::raw_sql("GRANT SELECT ON asset.fiat_rates TO invictus_cohort_reader;
                    UPDATE asset.fiat_rates SET rate=0.930000, observed_at=statement_timestamp() WHERE currency='EUR';
                    REVOKE SELECT ON network.heads FROM invictus_cohort_reader;")
        .execute(&mut admin).await.unwrap();
    assert_eq!(
        reply(&app, "/v1/network", StatusCode::SERVICE_UNAVAILABLE).await["code"],
        "unavailable"
    );
    let fx = reply(&app, "/v1/rates", StatusCode::OK).await;
    assert_eq!(fx["rates"][0]["perUsd"]["value"], "0.930000");
    sqlx::query("GRANT SELECT ON network.heads TO invictus_cohort_reader")
        .execute(&mut admin)
        .await
        .unwrap();
    let net = reply(&app, "/v1/network", StatusCode::OK).await;
    assert_eq!(net["chains"][0]["gasUsd"]["value"], "7.500");
    println!("COHORT_NETWORK {net}");
    println!("COHORT_FX {fx}");
}
