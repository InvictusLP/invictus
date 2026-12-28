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
    let port = std::env::var("INVICTUS_DIRECTORY_TEST_PORT")
        .unwrap()
        .parse()
        .unwrap();
    assert!(port > 1024);
    let reader = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(connect(port, READER))
        .await
        .unwrap();
    let marked: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2 AND session_user=$2
         AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
         AND current_setting('invictus.directory_fixture',true)='rust-census-watermark'
         AND NOT has_table_privilege(current_user,'market.directory_counts','UPDATE')",
    )
    .bind(DATABASE)
    .bind(READER)
    .fetch_one(&reader)
    .await
    .unwrap();
    assert!(marked, "fixture only");
    let app = router(reader, Settings::default());

    for (chain, protocol) in [
        ("ethereum", "uniswap"),
        ("base", "uniswap"),
        ("bsc", "uniswap"),
        ("hyperevm", "uniswap"),
        ("arc", "uniswap"),
        ("robinhood", "uniswap"),
        ("solana", "meteora"),
    ] {
        let path = format!("/v1/pools?chain={chain}");
        let data = read(&app, &path, StatusCode::OK).await;
        assert_eq!(data["total"], if chain == "bsc" { 2 } else { 1 }, "{chain}");
        assert_eq!(data["asOf"], STAMP, "{chain}");
        let data = read(
            &app,
            &format!("{path}&protocols={protocol}"),
            StatusCode::OK,
        )
        .await;
        assert!(data["total"].is_null(), "{chain}");
        assert_eq!(data["asOf"], STAMP, "{chain}");
        let volume = read(
            &app,
            &format!("{path}&protocols={protocol}&sort=volume"),
            StatusCode::OK,
        )
        .await;
        assert_eq!(volume["asOf"], STAMP, "{chain}");
        assert!(
            volume["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row["volumeUsd"]["status"] == "unavailable"),
            "{chain}"
        );
    }

    let scope = "/v1/pools?chain=bsc,arc&protocols=uniswap,pancake&limit=2";
    let mixed = read(&app, scope, StatusCode::OK).await;
    assert!(mixed["total"].is_null());
    let mixed_cursor = mixed["nextCursor"].as_str().unwrap();
    let next = read(
        &app,
        &format!("/v1/pools?chain=arc,bsc&protocols=pancake,uniswap&limit=2&cursor={mixed_cursor}"),
        StatusCode::OK,
    )
    .await;
    let identities: Vec<_> = mixed["items"]
        .as_array()
        .unwrap()
        .iter()
        .chain(next["items"].as_array().unwrap())
        .map(|item| {
            (
                item["identity"]["chain"].as_str().unwrap(),
                item["identity"]["protocol"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        identities
            .iter()
            .filter(|id| **id == ("bsc", "uniswap"))
            .count(),
        2
    );
    assert_eq!(
        identities
            .iter()
            .filter(|id| **id == ("arc", "uniswap"))
            .count(),
        1
    );
    assert_eq!(identities.len(), 3);
    assert!(next["nextCursor"].is_null());

    let union_path = "/v1/pools?chain=bsc&protocols=pancake,uniswap&limit=1";
    let union = read(&app, union_path, StatusCode::OK).await;
    assert_eq!(union["items"][0]["identity"]["protocol"], "uniswap");
    assert!(union["total"].is_null());
    let union_cursor = union["nextCursor"].as_str().unwrap();
    let next = read(
        &app,
        &format!("/v1/pools?chain=bsc&protocols=uniswap,pancake&limit=1&cursor={union_cursor}"),
        StatusCode::OK,
    )
    .await;
    assert_eq!(next["items"][0]["identity"]["protocol"], "uniswap");
    assert_ne!(
        union["items"][0]["identity"]["poolKey"],
        next["items"][0]["identity"]["poolKey"]
    );
    assert!(next["nextCursor"].is_null());

    let first = read(&app, "/v1/pools?chain=bsc&limit=1", StatusCode::OK).await;
    let cursor = first["nextCursor"]
        .as_str()
        .expect("normal first-page cursor");
    let mut admin = PgConnection::connect_with(&connect(port, "postgres"))
        .await
        .unwrap();
    let marked: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_setting('invictus.directory_fixture',true)='rust-census-watermark'
         AND host(inet_server_addr())='127.0.0.1'",
    ).bind(DATABASE).fetch_one(&mut admin).await.unwrap();
    assert!(marked, "fixture only");
    sqlx::query(
        "INSERT INTO market.pool_windows (pool_id,timeframe,fees_usd,fee_apr,as_of)
         VALUES (1,'4h',0,7.00000000000000000002,'2019-01-01T00:00:00Z'),
                (8,'4h',20.00000000000000000002,0,'2019-01-01T00:00:00Z')",
    )
    .execute(&mut admin)
    .await
    .unwrap();

    for (sort, field, first_value) in [
        ("fees", "feesUsd", "20.00000000000000000002"),
        ("apr", "feeAprPercent", "7.00000000000000000002"),
    ] {
        let path = format!("/v1/pools?chain=bsc&timeframe=4h&sort={sort}&limit=1");
        let first = read(&app, &path, StatusCode::OK).await;
        assert_eq!(first["items"][0][field]["value"], first_value);
        assert_eq!(first["asOf"], 1_546_300_800);
        let cursor = first["nextCursor"].as_str().expect("stored figure cursor");
        let second = read(&app, &format!("{path}&cursor={cursor}"), StatusCode::OK).await;
        assert_eq!(second["items"][0][field]["value"], "0");
        assert!(second["nextCursor"].is_null());
    }

    sqlx::query(
        "UPDATE market.pool_cards SET
          price_usd=CASE pool_id WHEN 1 THEN 9.00000000000000000001 ELSE 9.00000000000000000002 END,
          market_cap_usd=CASE pool_id WHEN 1 THEN 100 ELSE 999 END,
          sources=CASE pool_id WHEN 1 THEN '{\"exclusions\":\"reviewed\"}'::jsonb ELSE '{}'::jsonb END,
          pool_created_at=CASE pool_id WHEN 1 THEN '2020-01-01T00:00:00.2Z'::timestamptz
                                       ELSE '2020-01-01T00:00:00.1Z' END
         WHERE pool_id IN (1,8)",
    ).execute(&mut admin).await.unwrap();
    let ranked = read(
        &app,
        "/v1/pools?chain=bsc&sort=price&limit=1",
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        ranked["items"][0]["priceUsd"]["value"],
        "9.00000000000000000002"
    );
    let ranked = read(
        &app,
        "/v1/pools?chain=bsc&sort=marketCap&limit=2",
        StatusCode::OK,
    )
    .await;
    assert_eq!(ranked["items"][0]["marketCapUsd"]["value"], "100");
    assert_eq!(ranked["items"][1]["marketCapUsd"]["status"], "unavailable");
    let age = "/v1/pools?chain=bsc&sort=age&limit=1";
    let ranked = read(&app, age, StatusCode::OK).await;
    assert_eq!(
        ranked["items"][0]["identity"]["poolKey"]["value"],
        format!("0x{}", "01".repeat(20))
    );
    let age_cursor = ranked["nextCursor"].as_str().unwrap();
    let ranked = read(&app, &format!("{age}&cursor={age_cursor}"), StatusCode::OK).await;
    assert_eq!(
        ranked["items"][0]["identity"]["poolKey"]["value"],
        format!("0x{}", "88".repeat(20))
    );
    assert!(ranked["nextCursor"].is_null());

    sqlx::query("DELETE FROM market.pool_cards WHERE pool_id=8")
        .execute(&mut admin)
        .await
        .unwrap();
    let next = read(
        &app,
        &format!("/v1/pools?chain=bsc&limit=1&cursor={cursor}"),
        StatusCode::SERVICE_UNAVAILABLE,
    )
    .await;
    assert_eq!(next["code"], "unavailable");

    sqlx::query(
        "UPDATE market.directory_counts SET as_of=now()+interval '1 hour' WHERE chain_no=2",
    )
    .execute(&mut admin)
    .await
    .unwrap();
    let future = read(
        &app,
        "/v1/pools?chain=hyperevm",
        StatusCode::SERVICE_UNAVAILABLE,
    )
    .await;
    assert_eq!(future["code"], "unavailable");
    sqlx::query("DELETE FROM market.directory_counts WHERE chain_no=3")
        .execute(&mut admin)
        .await
        .unwrap();
    let without_count = read(&app, "/v1/pools?chain=arc", StatusCode::OK).await;
    assert!(without_count["total"].is_null());
    assert_ne!(without_count["asOf"], STAMP);
}
