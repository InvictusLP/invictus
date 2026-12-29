#![cfg(feature = "dispatch-executable")]
use invictus_rust_worker::intake::{
    DrainCancellation, Error, Intake,
    queue::{Failure, Request},
};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{net::Ipv4Addr, time::Duration};

#[tokio::test(flavor = "current_thread")]
#[ignore = "run through tests/queue.mjs on its own migrated Testcontainer"]
async fn redelivery_crash_lease_loss_provider_retry_and_shutdown() {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).unwrap();
    let (db, port, nonce): (String, u16, String) = serde_json::from_str(&line).unwrap();
    assert!(
        db.starts_with("t_") && db.len() == 34 && db[2..].bytes().all(|c| c.is_ascii_hexdigit())
    );
    assert!(nonce.len() == 32 && nonce.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(port > 1024);
    let role = "queue_fixture_worker";
    let opts = PgConnectOptions::new_without_pgpass()
        .host("127.0.0.1")
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(port)
        .username(role)
        .database(&db)
        .password(&nonce)
        .ssl_mode(PgSslMode::Disable);
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(opts)
        .await
        .unwrap();
    let verified: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2
         AND current_setting('invictus.test_instance',true)=$1 AND inet_server_port()=5432",
    )
    .bind(&db)
    .bind(role)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(verified);
    let queue = Intake::new(pool.clone(), &db, role, "worker").unwrap();
    let request = Request::tick("fx", "", 3600000, 3600000).unwrap();
    let (a, b) = tokio::join!(queue.enqueue(&request), queue.enqueue(&request));
    assert_ne!(a.unwrap(), b.unwrap());
    let stop = DrainCancellation::new();
    stop.request_stop();
    assert!(queue.claim("fx", 60000, &stop).await.unwrap().is_none());
    let running = DrainCancellation::new();
    let old = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    {
        let interrupted = queue.complete(&old, async |conn| {
            sqlx::query("INSERT INTO worker_job.effects VALUES ('fx')")
                .execute(conn)
                .await?;
            tx.send(()).map_err(|_| Error::Storage)?;
            std::future::pending::<Result<(), Error>>().await
        });
        tokio::select! {
            _ = interrupted => panic!("effect ended before crash"),
            signal = &mut rx => signal.unwrap()
        }
    }
    sqlx::query("UPDATE worker_job.jobs SET lease_until=clock_timestamp()")
        .execute(&pool)
        .await
        .unwrap();
    let current = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    assert!(queue.complete(&old, async |_| Ok(())).await.is_err());
    assert!(queue.fail(&old, Failure::Timeout).await.is_err());
    assert!(queue.renew(&old).await.is_err());
    queue.renew(&current).await.unwrap();
    let fresh: bool = sqlx::query_scalar("SELECT lease_until > clock_timestamp()+interval '55 seconds' FROM worker_job.jobs WHERE kind='fx'").fetch_one(&pool).await.unwrap();
    assert!(fresh);
    queue.fail(&current, Failure::Provider).await.unwrap();
    sqlx::query("UPDATE worker_job.jobs SET due_at=clock_timestamp()")
        .execute(&pool)
        .await
        .unwrap();
    let again = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    queue
        .complete(&again, async |conn| {
            sqlx::query("INSERT INTO worker_job.effects VALUES ('fx')")
                .execute(conn)
                .await?;
            running.request_stop();
            Ok(())
        })
        .await
        .unwrap();
    assert!(queue.complete(&again, async |_| Ok(())).await.is_err());
    assert!(!queue.enqueue(&request).await.unwrap());
    assert!(
        queue
            .claim("fx", 60000, &DrainCancellation::new())
            .await
            .unwrap()
            .is_none()
    );
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM worker_job.effects")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 1);
    sqlx::query(
        "UPDATE worker_job.jobs SET finished_at=now()-interval '48 hours' WHERE state='done'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let swept: i64 = sqlx::query_scalar("SELECT worker_job.sweep('fx',1)")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(swept, 1);
    assert!(!queue.enqueue(&request).await.unwrap());
    let next = Request::tick("fx", "", 7200000, 3600000).unwrap();
    assert!(queue.enqueue(&next).await.unwrap());
    let service = invictus_rust_worker::intake::service::Service::new(
        "position-valuation,alert-range,alert-account,alert-digest,idempotency-purge,candle-repair",
    )
    .unwrap();
    for _ in 0..2 {
        service
            .pass(&queue, 1_800_000_000_000, &DrainCancellation::new())
            .await
            .unwrap();
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM worker_job.jobs WHERE state='done'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 5);
    pool.close().await;
}
