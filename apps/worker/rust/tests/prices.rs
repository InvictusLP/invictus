#![cfg(feature = "dispatch-executable")]
use invictus_worker::intake::{DrainCancellation, Intake, service::Service};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::net::Ipv4Addr;

type Stored = Vec<(i64, Option<String>, String, i64)>;

async fn stored(pool: &sqlx::PgPool) -> Stored {
    sqlx::query_as(
        "SELECT token_id,trim_scale(price_usd)::text,state,extract(epoch FROM observed_at)::bigint
         FROM asset.prices ORDER BY token_id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run through tests/prices.mjs on its own migrated Testcontainer"]
async fn stored_pool_states_become_stored_prices() {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).unwrap();
    let (db, port, nonce): (String, u16, String) = serde_json::from_str(&line).unwrap();
    let role = "price_fixture_worker";
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(std::time::Duration::from_secs(3))
        .connect_with(
            PgConnectOptions::new_without_pgpass()
                .host("127.0.0.1")
                .hostaddr(Ipv4Addr::LOCALHOST)
                .port(port)
                .username(role)
                .database(&db)
                .password(&nonce)
                .ssl_mode(PgSslMode::Disable),
        )
        .await
        .unwrap();
    let ours: bool =
        sqlx::query_scalar("SELECT current_setting('invictus.test_instance',true)=current_database() AND current_database()=$1")
            .bind(&db)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(ours);
    let step = async |name: &str| {
        sqlx::query("SELECT public.fixture_step($1)")
            .bind(name)
            .execute(&pool)
            .await
            .unwrap();
    };
    let queue = Intake::new(pool.clone(), &db, role, "worker").unwrap();
    let mut service = Service::new("token-prices").unwrap();
    let stop = DrainCancellation::new();
    let at = 1_900_000_000;

    // Without a registered anchor there is no dollar to measure in.
    service.pass(&queue, at * 1000, &stop).await.unwrap();
    assert_eq!(stored(&pool).await, vec![]);

    step("anchors").await;
    // Inside one tick nothing runs again.
    service.pass(&queue, at * 1000 + 1, &stop).await.unwrap();
    assert_eq!(stored(&pool).await, vec![]);

    let row =
        |id: i64, price: &str, state: &str, at: i64| (id, Some(price.into()), state.into(), at);
    service.pass(&queue, (at + 5) * 1000, &stop).await.unwrap();
    // The quiet WETH pool is as fresh as the chain. The native coin and its wrapper share a price, the memecoin is
    // priced through them, and the token whose pool has no known holdings gets no price at all.
    assert_eq!(
        stored(&pool).await,
        vec![
            row(3, "1", "exact", at),
            row(4, "2000", "exact", at),
            row(5, "2000", "exact", at),
            row(6, "0.0001", "exact", at),
            row(7, "1", "exact", at),
        ]
    );

    let version = async || -> Vec<String> {
        sqlx::query_scalar("SELECT xmin::text FROM asset.prices ORDER BY token_id")
            .fetch_all(&pool)
            .await
            .unwrap()
    };
    let before = version().await;
    service.pass(&queue, (at + 10) * 1000, &stop).await.unwrap();
    assert_eq!(
        version().await,
        before,
        "an unchanged price is not rewritten"
    );

    // USDC and USDT no longer trade at par, and nothing says which of them moved.
    step("depeg").await;
    service.pass(&queue, (at + 65) * 1000, &stop).await.unwrap();
    assert_eq!(
        stored(&pool).await,
        vec![
            row(3, "1", "disputed", at + 60),
            row(4, "2000", "disputed", at + 60),
            row(5, "2000", "disputed", at + 60),
            row(6, "0.0001", "disputed", at + 60),
            row(7, "1", "disputed", at + 60),
        ]
    );
    pool.close().await;
}
