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

    service.pass(&queue, at * 1000, &stop).await.unwrap();
    let missing = stored(&pool).await;
    assert!(!missing.is_empty());
    assert!(
        missing
            .iter()
            .all(|r| r.1.is_none() && r.2 == "unavailable")
    );
    step("anchors").await;
    service.pass(&queue, at * 1000 + 1, &stop).await.unwrap();
    assert_eq!(
        stored(&pool).await,
        missing,
        "registration alone cannot establish a dollar"
    );
    step("observations").await;
    service.pass(&queue, (at + 5) * 1000, &stop).await.unwrap();
    let prices = stored(&pool).await;
    for (id, price, state) in [
        (3, "1", "exact"),
        (4, "2000", "disputed"),
        (5, "2000", "disputed"),
        (6, "0.0001", "disputed"),
        (7, "1", "exact"),
    ] {
        assert!(
            prices.contains(&(id, Some(price.into()), state.into(), at + 5)),
            "{prices:?}"
        );
    }
    let totals: Vec<i32> =
        sqlx::query_scalar("SELECT total FROM market.directory_counts WHERE tab='all'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(totals, vec![5, 5]);
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM market.pool_cards WHERE price_usd IS NULL AND gaps?'price_usd'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(count > 0);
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

    step("depeg").await;
    service.pass(&queue, (at + 65) * 1000, &stop).await.unwrap();
    let prices = stored(&pool).await;
    assert!(prices.contains(&(3, Some("1".into()), "exact".into(), at + 5)));
    assert!(prices.contains(&(7, Some("0.9".into()), "disputed".into(), at + 65)));
    let due: bool =
        sqlx::query_scalar("SELECT window_at<=now() FROM market.pool_due WHERE pool_id=5")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(due, "a moved feed makes the windows of its pools due");
    pool.close().await;
}
