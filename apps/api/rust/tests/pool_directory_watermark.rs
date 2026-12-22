#![cfg(feature = "public-v1")]

use std::net::Ipv4Addr;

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
use tower::ServiceExt;

const DATABASE: &str = "invictus_directory_watermark_fixture";
const READER: &str = "invictus_census_reader";
const STAMP: i64 = 1_577_836_800;

fn connect(port: u16, user: &str) -> PgConnectOptions {
    PgConnectOptions::new_without_pgpass()
        .host("127.0.0.1")
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(port)
        .database(DATABASE)
        .username(user)
        .ssl_mode(PgSslMode::Disable)
}

async fn read(app: &Router, path: &str, status: StatusCode) -> Value {
    let request = Request::builder().uri(path).body(Body::empty()).unwrap();
    let (head, body) = app.clone().oneshot(request).await.unwrap().into_parts();
    assert_eq!(head.status, status, "{path}");
    assert_eq!(head.headers[header::CACHE_CONTROL], "no-store");
    serde_json::from_slice(&to_bytes(body, 64 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "run only against the isolated, marked seven-chain PostgreSQL fixture"]
async fn seven_chains_report_their_stored_census_time_and_refuse_unwitnessed_empty_pages() {
    assert!(!std::env::vars_os().any(|(key, _)| key.to_string_lossy().starts_with("PG")));
    let port = std::env::var("INVICTUS_DIRECTORY_TEST_PORT").unwrap().parse().unwrap();
    assert!(port > 1024);
    let reader = PgPoolOptions::new().max_connections(2)
        .connect_with(connect(port, READER)).await.unwrap();
    let marked: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2 AND session_user=$2
         AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
         AND current_setting('invictus.directory_fixture',true)='rust-census-watermark'
         AND NOT has_table_privilege(current_user,'market.directory_counts','UPDATE')",
    ).bind(DATABASE).bind(READER).fetch_one(&reader).await.unwrap();
    assert!(marked, "fixture only");
    let app = router(reader, Settings::default());

    for (chain, protocol) in [
        ("ethereum", "uniswap"), ("base", "uniswap"), ("bsc", "uniswap"),
        ("hyperevm", "uniswap"), ("arc", "uniswap"), ("robinhood", "uniswap"),
        ("solana", "meteora"),
    ] {
        let path = format!("/v1/pools?chain={chain}");
        let data = read(&app, &path, StatusCode::OK).await;
        assert_eq!(data["total"], if chain == "bsc" { 2 } else { 1 }, "{chain}");
        assert_eq!(data["asOf"], STAMP, "{chain}");
        let data = read(&app, &format!("{path}&protocols={protocol}"), StatusCode::OK).await;
        assert!(data["total"].is_null(), "{chain}");
        assert_eq!(data["asOf"], STAMP, "{chain}");
    }

    let first = read(&app, "/v1/pools?chain=bsc&limit=1", StatusCode::OK).await;
    let cursor = first["nextCursor"].as_str().expect("normal first-page cursor");
    let mut admin = PgConnection::connect_with(&connect(port, "postgres")).await.unwrap();
    let marked: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_setting('invictus.directory_fixture',true)='rust-census-watermark'
         AND host(inet_server_addr())='127.0.0.1'",
    ).bind(DATABASE).fetch_one(&mut admin).await.unwrap();
    assert!(marked, "fixture only");
    sqlx::query("DELETE FROM market.pool_cards WHERE pool_id=8").execute(&mut admin).await.unwrap();
    let next = read(&app, &format!("/v1/pools?chain=bsc&limit=1&cursor={cursor}"), StatusCode::SERVICE_UNAVAILABLE).await;
    assert_eq!(next["code"], "unavailable");

    sqlx::query("UPDATE market.directory_counts SET as_of=now()+interval '1 hour' WHERE chain_no=2")
        .execute(&mut admin).await.unwrap();
    let future = read(&app, "/v1/pools?chain=hyperevm", StatusCode::SERVICE_UNAVAILABLE).await;
    assert_eq!(future["code"], "unavailable");
    sqlx::query("DELETE FROM market.directory_counts WHERE chain_no=3").execute(&mut admin).await.unwrap();
    let without_count = read(&app, "/v1/pools?chain=arc", StatusCode::OK).await;
    assert!(without_count["total"].is_null());
    assert_ne!(without_count["asOf"], STAMP);
}
