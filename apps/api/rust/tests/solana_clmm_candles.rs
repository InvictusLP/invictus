#![cfg(feature = "solana-clmm-read")]

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    routing::get,
};
use invictus_api::public_v1::solana_clmm_candles::{
    CandleError, ClosedWindow, Unit, WitnessedMinute, read,
};
use serde_json::{Value, json};
use sqlx::{
    Connection, PgConnection, PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{env, path::Path};
use tower::ServiceExt;

const FROM: i64 = 1_794_130_740;
const TO: i64 = 1_794_131_040;
const QUIET: i64 = 1_794_130_860;
const PRICE: &str = "89.242335327603143114816481";

async fn http_window(pool: &PgPool, unit: Unit, witnesses: Vec<WitnessedMinute>) -> Value {
    let pool = pool.clone();
    // Expose the read only inside this fixture; the deployed router is untouched.
    let route = Router::new().route(
        "/__fixture/candles",
        get(move || async move {
            read(
                &pool,
                ClosedWindow {
                    pool_id: 1,
                    from: FROM,
                    to: TO,
                    unit,
                },
                2,
                &witnesses,
            )
            .await
            .map(Json)
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
        }),
    );
    let response = route
        .oneshot(
            Request::builder()
                .uri("/__fixture/candles")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 64_000).await.unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "uses the isolated local database seeded by the native indexer restart fixture"]
async fn held_clmm_swap_endpoints_do_not_imply_interior_tradeless_minutes() {
    let root = env::var("INVICTUS_CLMM_PG_ROOT").unwrap();
    assert!(Path::new(&root).is_absolute());
    let name = Path::new(&root).file_name().unwrap().to_str().unwrap();
    let suffix = name.strip_prefix("clmm-pg.").unwrap();
    assert_eq!(suffix.len(), 8);
    assert!(suffix.bytes().all(|b| b.is_ascii_alphanumeric()));
    let database = format!("invictus_clmm_{}", suffix.to_ascii_lowercase());
    let ops = PgConnectOptions::new()
        .host("127.0.0.1")
        .port(env::var("INVICTUS_CLMM_PG_PORT").unwrap().parse().unwrap())
        .ssl_mode(PgSslMode::Disable)
        .username(&env::var("INVICTUS_CLMM_PG_USER").unwrap())
        .database(&database);
    let mut admin = PgConnection::connect_with(&ops).await.unwrap();
    let actual: (String,String,bool) = sqlx::query_as(
        "SELECT current_database(),current_setting('data_directory'),inet_server_addr()=inet '127.0.0.1'",
    ).fetch_one(&mut admin).await.unwrap();
    assert_eq!(actual, (database, format!("{root}/data"), true));

    // Minimum token registry shape, independent fixture metadata (9 and 6 decimals).
    // The first swap is the genuine persisted output of the prior Rust writer fixture.
    sqlx::raw_sql("
       CREATE SCHEMA network;
       CREATE TABLE network.chains (chain_no smallint PRIMARY KEY,caip2 text NOT NULL,enabled boolean NOT NULL);
       INSERT INTO network.chains VALUES (103,'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',true);
       CREATE SCHEMA asset;
       CREATE TABLE asset.tokens (chain_no smallint,token_id bigint,symbol text,decimals smallint,
                                  PRIMARY KEY(chain_no,token_id));
       INSERT INTO asset.tokens VALUES (103,11,'BASETEST',9),(103,12,'QUOTETEST',6);
       ALTER TABLE market.pools ADD COLUMN token0_id bigint, ADD COLUMN token1_id bigint;
       UPDATE market.pools SET token0_id=11,token1_id=12 WHERE pool_id=1 AND chain_no=103;
       CREATE TABLE market.pool_cards (pool_id bigint,chain_no smallint,base_token_id bigint,
                                       quote_token_id bigint,PRIMARY KEY(pool_id,chain_no));
       INSERT INTO market.pool_cards VALUES (1,103,11,12);
    ").execute(&mut admin).await.unwrap();
    let seeded: (String, i64, i32) = sqlx::query_as(
        "SELECT sqrt_price::text, extract(epoch FROM block_time)::bigint, event_ordinal
         FROM market.swaps WHERE pool_id=1 AND chain_no=103",
    )
    .fetch_one(&mut admin)
    .await
    .unwrap();
    assert_eq!(
        seeded,
        (
            String::from("23668190001663789614365671424"),
            1_794_130_789,
            45
        )
    );
    let result = sqlx::query(
        "INSERT INTO market.swaps(chain_no,block_time,block_hash,tx_hash,event_ordinal,
           block_number,tx_index,event_index,pool_id,amount0,amount1,sqrt_price,decoder_rev)
         SELECT chain_no,to_timestamp(1794131030),decode(repeat('ab',32),'hex'),tx_hash,
           event_ordinal,block_number+500,tx_index,event_index,pool_id,amount0,amount1,sqrt_price,decoder_rev
         FROM market.swaps WHERE pool_id=1 AND chain_no=103",
    ).execute(&mut admin).await.unwrap();
    assert_eq!(result.rows_affected(), 1);

    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(ops)
        .await
        .unwrap();
    let absent = http_window(
        &pool,
        Unit::Quote,
        vec![WitnessedMinute {
            pool_id: 2,
            starts_at: QUIET,
        }],
    )
    .await;
    assert_eq!(
        absent["subject"],
        json!({"base":"BASETEST","quote":"QUOTETEST"})
    );
    assert_eq!(absent["interval"], "1m");
    assert!(absent["usdCoverage"].is_null());
    assert!(absent["older"].is_null());
    let buckets = absent["items"].as_array().unwrap();
    assert_eq!(buckets.len(), 5);
    for index in [0, 4] {
        assert_eq!(buckets[index]["kind"], "traded");
        assert_eq!(buckets[index]["coverage"], "partial");
        for key in ["open", "high", "low", "close"] {
            assert_eq!(buckets[index][key], PRICE);
        }
        assert_eq!(buckets[index]["volumeUsd"]["status"], "unavailable");
    }
    for (offset, row) in buckets[1..4].iter().enumerate() {
        assert_eq!(
            row,
            &json!({"time":FROM+60*(offset as i64+1),"kind":"missing","coverage":"missing","reason":"no-data"})
        );
    }
    let with_witness = http_window(
        &pool,
        Unit::Quote,
        vec![WitnessedMinute {
            pool_id: 1,
            starts_at: QUIET,
        }],
    )
    .await;
    assert_eq!(
        with_witness["items"][2],
        json!({"time":QUIET,"kind":"no_trades","coverage":"complete"})
    );
    assert_eq!(with_witness["items"][1], buckets[1]);
    assert_eq!(with_witness["items"][3], buckets[3]);
    let after_withdrawal = http_window(&pool, Unit::Quote, vec![]).await;
    assert_eq!(after_withdrawal["items"], absent["items"]);
    let usd = http_window(&pool, Unit::Usd, vec![]).await;
    assert_eq!(usd["usdCoverage"], "none");
    assert_eq!(usd["items"][0]["reason"], "no-usd-price");
    assert_eq!(usd["items"][4]["reason"], "no-usd-price");
    assert!(usd["items"][0].get("close").is_none());

    sqlx::query("UPDATE market.pool_cards SET base_token_id=12,quote_token_id=11 WHERE pool_id=1")
        .execute(&mut admin)
        .await
        .unwrap();
    let inverse = http_window(&pool, Unit::Quote, vec![]).await;
    assert_eq!(
        inverse["subject"],
        json!({"base":"QUOTETEST","quote":"BASETEST"})
    );
    assert_eq!(inverse["items"][0]["close"], "0.011205444101491307823288");

    sqlx::query("UPDATE asset.tokens SET decimals=NULL WHERE token_id=11")
        .execute(&mut admin)
        .await
        .unwrap();
    let input = ClosedWindow {
        pool_id: 1,
        from: FROM,
        to: TO,
        unit: Unit::Quote,
    };
    assert!(matches!(
        read(&pool, input, 2, &[]).await,
        Err(CandleError::UnwitnessedPool)
    ));
}
