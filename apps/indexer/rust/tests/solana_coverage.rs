use invictus_indexer::solana_coverage::{
    Bucket, ChartBucket, Disposition, SwapObservation, chart_bucket, classify_scanned_range,
};
use sqlx::{
    PgPool, Postgres, Transaction,
    postgres::{PgConnectOptions, PgSslMode},
};

async fn local_db() -> PgPool {
    let port = std::env::var("INVICTUS_ROBINHOOD_ARCHIVE_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let nonce = std::env::var("INVICTUS_ROBINHOOD_ARCHIVE_NONCE").unwrap();
    let pool = PgPool::connect_with(
        PgConnectOptions::new()
            .host("127.0.0.1")
            .port(port)
            .username("archive_observer")
            .database("invictus_archive_fixture")
            .ssl_mode(PgSslMode::Disable),
    )
    .await
    .unwrap();
    let exact: bool = sqlx::query_scalar(
        "SELECT current_setting('invictus.robinhood_fixture',true)=$1
        AND session_user='archive_observer' AND inet_server_addr()='127.0.0.1'::inet",
    )
    .bind(nonce)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(exact);
    pool
}

async fn effect(
    tx: &mut Transaction<'_, Postgres>,
    from: i64,
    to: i64,
    events: &[SwapObservation],
) -> Result<bool, sqlx::Error> {
    let buckets = classify_scanned_range(from, to, events).unwrap();
    let updated = sqlx::query(
        "UPDATE held_archive.solana_scan SET next_minute=$2
        WHERE scope='synthetic-raydium-clmm-one-pool' AND next_minute=$1",
    )
    .bind(from)
    .bind(to)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    if updated != 1 {
        return Ok(false);
    }
    for (minute, bucket) in buckets {
        let (indexed, refused) = match bucket {
            Bucket::NoTrades => (0, 0),
            Bucket::Indexed { trades } => (trades, 0),
            Bucket::Incomplete { indexed, refused } => (indexed, refused),
        };
        sqlx::query(
            "INSERT INTO held_archive.solana_minute(minute,indexed,refused) VALUES($1,$2,$3)",
        )
        .bind(minute)
        .bind(i32::try_from(indexed).unwrap())
        .bind(i32::try_from(refused).unwrap())
        .execute(&mut **tx)
        .await?;
    }
    Ok(true)
}

async fn verify_after_commit(pool: &PgPool) {
    let rows: Vec<(i64, i32, i32)> = sqlx::query_as(
        "SELECT minute,indexed,refused FROM held_archive.solana_minute ORDER BY minute",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (600, 1, 0),
            (660, 0, 0),
            (720, 0, 1),
            (780, 1, 0),
            (840, 1, 0)
        ]
    );
    let scan: i64 = sqlx::query_scalar("SELECT next_minute FROM held_archive.solana_scan")
        .fetch_one(pool)
        .await
        .unwrap();
    assert_eq!(scan, 900);
    let no_trades: Vec<i64> = sqlx::query_scalar(
        "SELECT minute FROM held_archive.solana_minute
        WHERE indexed=0 AND refused=0",
    )
    .fetch_all(pool)
    .await
    .unwrap();
    assert_eq!(no_trades, [660]);
    let evidence = rows
        .into_iter()
        .map(|(time, indexed, refused)| {
            (
                time,
                match (indexed, refused) {
                    (0, 0) => Bucket::NoTrades,
                    (trades, 0) => Bucket::Indexed {
                        trades: trades as u32,
                    },
                    _ => Bucket::Incomplete {
                        indexed: indexed as u32,
                        refused: refused as u32,
                    },
                },
            )
        })
        .collect();
    assert_eq!(
        chart_bucket(660, 60, &evidence, None::<&str>),
        ChartBucket::CheckedNoTrades
    );
    assert_eq!(
        chart_bucket(600, 60, &evidence, Some("stored")),
        ChartBucket::Traded("stored")
    );
    assert_eq!(
        chart_bucket(720, 60, &evidence, None::<&str>),
        ChartBucket::Missing
    );
    assert_eq!(
        chart_bucket(725, 5, &evidence, None::<&str>),
        ChartBucket::Missing
    );
    assert_eq!(
        chart_bucket(900, 60, &evidence, None::<&str>),
        ChartBucket::Missing
    );
    for basis in ["stored", "provider"] {
        assert_eq!(
            chart_bucket(720, 60, &evidence, Some(basis)),
            ChartBucket::Missing
        );
        assert_eq!(
            chart_bucket(600, 300, &evidence, Some(basis)),
            ChartBucket::Missing
        );
    }
    let encode = |time, outcome| match outcome {
        ChartBucket::Missing => serde_json::json!({
            "time":time,"kind":"missing","coverage":"missing","reason":"no-data",
        }),
        ChartBucket::CheckedNoTrades => serde_json::json!({
            "time":time,"kind":"no_trades","coverage":"complete",
        }),
        ChartBucket::Traded(_) => panic!("this fixture exports gap and checked quiet only"),
    };
    if std::env::var_os("INVICTUS_SOLANA_RESTART_VERIFY").is_some() {
        if let Some(out) = std::env::var_os("INVICTUS_SOLANA_WIRE") {
            let ordinary = [
                encode(660, chart_bucket(660, 60, &evidence, None::<&str>)),
                encode(720, chart_bucket(720, 60, &evidence, Some("stored"))),
            ];
            let aggregate = [encode(
                600,
                chart_bucket(600, 300, &evidence, Some("provider")),
            )];
            std::fs::write(
                out,
                serde_json::json!([ordinary.as_slice(), aggregate.as_slice()]).to_string(),
            )
            .unwrap();
        }
    }
}

#[tokio::test]
#[ignore = "disposable nonce-bound PostgreSQL only, explicitly synthetic scan"]
async fn refusal_survives_scan_progress() {
    use Disposition::*;
    let pool = local_db().await;
    if std::env::var_os("INVICTUS_SOLANA_RESTART_VERIFY").is_some() {
        return verify_after_commit(&pool).await;
    }
    let event = |slot, unix_seconds, disposition| SwapObservation {
        slot,
        transaction_index: 0,
        event_index: 0,
        unix_seconds,
        disposition,
    };
    let initial = [
        event(10, 604, Indexed),
        event(11, 726, UnsupportedTransferFee),
        event(12, 782, Indexed),
    ];
    let later = [event(13, 841, Indexed)];
    let mut tx = pool.begin().await.unwrap();
    assert!(effect(&mut tx, 600, 840, &initial).await.unwrap());
    tx.rollback().await.unwrap();
    let empty: i64 = sqlx::query_scalar("SELECT count(*) FROM held_archive.solana_minute")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(empty, 0);
    let mut failing = pool.begin().await.unwrap();
    sqlx::query("INSERT INTO held_archive.solana_minute VALUES (720,0,1)")
        .execute(&mut *failing)
        .await
        .unwrap();
    let duplicate = effect(&mut failing, 600, 840, &initial).await.unwrap_err();
    assert_eq!(
        duplicate.as_database_error().unwrap().code().as_deref(),
        Some("23505")
    );
    failing.rollback().await.unwrap();
    let rolled_back: (i64, i64) = sqlx::query_as(
        "SELECT next_minute,
        (SELECT count(*) FROM held_archive.solana_minute) FROM held_archive.solana_scan",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(rolled_back, (600, 0));

    let mut tx = pool.begin().await.unwrap();
    assert!(effect(&mut tx, 600, 840, &initial).await.unwrap());
    tx.commit().await.unwrap();
    let mut stale = pool.begin().await.unwrap();
    assert!(!effect(&mut stale, 600, 840, &[]).await.unwrap());
    stale.rollback().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert!(effect(&mut tx, 840, 900, &later).await.unwrap());
    tx.commit().await.unwrap();
    verify_after_commit(&pool).await;
}
