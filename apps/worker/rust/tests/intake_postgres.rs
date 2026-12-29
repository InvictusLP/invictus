#![cfg(feature = "postgres-intake")]

use std::{net::Ipv4Addr, num::NonZeroU8, time::Duration};

use invictus_worker::intake::{DrainResult, DrainStop, Error, Intake, Outcome};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};

#[derive(serde::Deserialize)]
struct Fixture {
    database: String,
    nonce: String,
    port: u16,
    server: String,
    client: String,
    internal: i32,
    admin: String,
}

// Only the Vitest Testcontainers harness provides this one-use database over stdin.
// Pin both Docker-translated addresses, both ports and the nonce before any mutation.
static TARGET: std::sync::LazyLock<Fixture> = std::sync::LazyLock::new(|| {
    let mut input = String::new();
    std::io::stdin().read_line(&mut input).unwrap();
    let f: Fixture = serde_json::from_str(&input).unwrap();
    assert!(
        f.database.starts_with("t_")
            && f.database.len() == 34
            && f.database[2..].bytes().all(|c| c.is_ascii_hexdigit())
    );
    assert_eq!(f.nonce.len(), 32);
    assert!(f.nonce.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(f.port > 1024 && f.internal == 5432);
    assert!(
        f.server.parse::<std::net::IpAddr>().is_ok()
            && f.client.parse::<std::net::IpAddr>().is_ok()
    );
    f
});
const ROLE: &str = "marker_fixture_worker";
const TOKEN: &str =
    r#"{"type":"token.discovered","v":1,"chain":"eip155:8453","token":"0x1","block":{"number":3}}"#;

async fn fixture(username: &str) -> PgPool {
    let opts = PgConnectOptions::new_without_pgpass()
        .host("127.0.0.1")
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(TARGET.port)
        .password(if username == "postgres" {
            &TARGET.admin
        } else {
            &TARGET.nonce
        })
        .username(username)
        .database(&TARGET.database)
        .ssl_mode(PgSslMode::Disable);
    let pool = PgPoolOptions::new()
        .max_connections(3)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(opts)
        .await
        .unwrap();
    let witnessed: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2
         AND host(inet_server_addr())=$5
         AND host(inet_client_addr())=$6
         AND inet_server_port()=$3
         AND current_setting('invictus.marker_fixture_nonce',true)=$4",
    )
    .bind(&TARGET.database)
    .bind(username)
    .bind(TARGET.internal)
    .bind(&TARGET.nonce)
    .bind(&TARGET.server)
    .bind(&TARGET.client)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(witnessed);
    if username == "postgres" {
        let migrated: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM public.kysely_migration WHERE name='0064_worker_jobs')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(
            migrated,
            "run the workspace migrator on a fresh disposable database"
        );
        sql(&pool, "
          REVOKE UPDATE ON system.outbox FROM worker;
          GRANT USAGE ON SCHEMA types,system,worker_job TO marker_fixture_worker;
          GRANT SELECT(id,topic,payload,dispatched_at),UPDATE(dispatched_at) ON system.outbox TO marker_fixture_worker;
          GRANT SELECT(key,value) ON worker_job.dispatch_settings TO marker_fixture_worker;
          GRANT SELECT(singleton,owner),UPDATE(lock_marker) ON worker_job.control TO marker_fixture_worker;
          GRANT SELECT(kind,key,outbox_id,payload,state,terminal_code),
                INSERT(kind,key,outbox_id,payload,state,terminal_code,finished_at) ON worker_job.jobs TO marker_fixture_worker;
          GRANT SELECT(outbox_id,code),INSERT(outbox_id,code) ON worker_job.rejected TO marker_fixture_worker;
        ").await;
    }
    pool
}

async fn sql(pool: &PgPool, statements: &'static str) {
    sqlx::raw_sql(statements).execute(pool).await.unwrap();
}

async fn outbox(pool: &PgPool, topic: &str, payload: &str) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO system.outbox(topic,key,payload) VALUES ($1,'fixture',$2::jsonb) RETURNING id",
    )
    .bind(topic)
    .bind(payload)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn state(pool: &PgPool) -> (i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT count(*) FROM worker_job.jobs),
                (SELECT count(*) FROM worker_job.rejected),
                (SELECT count(*) FROM system.outbox WHERE dispatched_at IS NOT NULL)",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn dispatch_ack_requires_a_durable_matching_receipt() {
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker.clone(), &TARGET.database, ROLE, "worker").unwrap();
    let supported = outbox(&admin, "token.discovered", TOKEN).await;
    let unsupported = outbox(&admin, "unknown", r#"{"type":"unknown","v":1}"#).await;
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotOwner)
    ));
    assert!(matches!(
        intake.dispatch_one(supported).await,
        Err(Error::NotOwner)
    ));
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust' WHERE singleton;
                GRANT UPDATE (dispatched_at) ON system.outbox TO worker;",
    )
    .await;
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotOwner)
    ));
    assert!(matches!(
        intake.dispatch_one(supported).await,
        Err(Error::NotOwner)
    ));
    sql(
        &admin,
        "REVOKE UPDATE (dispatched_at) ON system.outbox FROM worker;",
    )
    .await;
    intake.check_readiness().await.unwrap();
    sql(
        &admin,
        "REVOKE SELECT (code) ON worker_job.rejected FROM marker_fixture_worker;",
    )
    .await;
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotReady)
    ));
    sql(
        &admin,
        "GRANT SELECT (code) ON worker_job.rejected TO marker_fixture_worker;
                 REVOKE UPDATE (lock_marker) ON worker_job.control FROM marker_fixture_worker;",
    )
    .await;
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotReady)
    ));
    sql(
        &admin,
        "GRANT UPDATE (lock_marker) ON worker_job.control TO marker_fixture_worker;
                 ALTER TABLE worker_job.jobs ENABLE ROW LEVEL SECURITY;",
    )
    .await;
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotReady)
    ));
    sql(
        &admin,
        "ALTER TABLE worker_job.jobs DISABLE ROW LEVEL SECURITY;",
    )
    .await;
    intake.check_readiness().await.unwrap();
    assert_eq!(state(&admin).await, (0, 0, 0));
    sql(
        &admin,
        "ALTER TABLE worker_job.jobs DROP CONSTRAINT jobs_pkey",
    )
    .await;
    assert!(matches!(
        intake.dispatch_one(supported).await,
        Err(Error::Storage)
    ));
    assert_eq!(state(&admin).await, (0, 0, 0));
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotReady)
    ));
    sql(
        &admin,
        "ALTER TABLE worker_job.jobs ADD PRIMARY KEY(kind,key);
                 ALTER TABLE worker_job.rejected DROP CONSTRAINT rejected_pkey;
                 ALTER TABLE worker_job.rejected ADD PRIMARY KEY(outbox_id) DEFERRABLE",
    )
    .await;
    assert!(matches!(
        intake.dispatch_one(unsupported).await,
        Err(Error::Storage)
    ));
    assert_eq!(state(&admin).await, (0, 0, 0));
    assert!(matches!(
        intake.check_readiness().await,
        Err(Error::NotReady)
    ));
    sql(
        &admin,
        "ALTER TABLE worker_job.rejected DROP CONSTRAINT rejected_pkey;
                 ALTER TABLE worker_job.rejected ADD PRIMARY KEY(outbox_id)",
    )
    .await;
    intake.check_readiness().await.unwrap();

    let privileged = Intake::new(admin.clone(), &TARGET.database, "postgres", "worker").unwrap();
    assert!(matches!(
        privileged.check_readiness().await,
        Err(Error::NotOwner)
    ));
    assert!(matches!(
        privileged.dispatch_one(supported).await,
        Err(Error::NotOwner)
    ));
    assert_eq!(state(&admin).await, (0, 0, 0));

    sql(
        &admin,
        "CREATE FUNCTION worker_job.suppress_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN RETURN NULL; END; $$;
                 CREATE TRIGGER skip_insert BEFORE INSERT ON worker_job.jobs
                   FOR EACH ROW EXECUTE FUNCTION worker_job.suppress_fixture();
                 CREATE TRIGGER skip_rejection BEFORE INSERT ON worker_job.rejected
                   FOR EACH ROW EXECUTE FUNCTION worker_job.suppress_fixture();",
    )
    .await;
    for id in [supported, unsupported] {
        assert!(matches!(
            intake.dispatch_one(id).await,
            Err(Error::ReceiptNotRecorded)
        ));
        assert_eq!(state(&admin).await, (0, 0, 0));
    }

    sql(&admin, "DROP TRIGGER skip_insert ON worker_job.jobs;
                 DROP TRIGGER skip_rejection ON worker_job.rejected;
                 CREATE FUNCTION worker_job.erase_insert_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN DELETE FROM worker_job.jobs WHERE outbox_id=NEW.outbox_id; RETURN NULL; END; $$;
                 CREATE TRIGGER erase_insert AFTER INSERT ON worker_job.jobs
                   FOR EACH ROW EXECUTE FUNCTION worker_job.erase_insert_fixture();
                 GRANT DELETE ON worker_job.jobs TO marker_fixture_worker;").await;
    assert!(matches!(
        intake.dispatch_one(supported).await,
        Err(Error::ReceiptNotRecorded)
    ));
    assert_eq!(state(&admin).await, (0, 0, 0));
    sql(
        &admin,
        "DROP TRIGGER erase_insert ON worker_job.jobs;
                 REVOKE DELETE ON worker_job.jobs FROM marker_fixture_worker;
                 CREATE TRIGGER skip_ack BEFORE UPDATE ON system.outbox
                   FOR EACH ROW EXECUTE FUNCTION worker_job.suppress_fixture();",
    )
    .await;

    for id in [supported, unsupported] {
        assert!(matches!(
            intake.dispatch_one(id).await,
            Err(Error::SourceNotAcknowledged)
        ));
        assert_eq!(state(&admin).await, (0, 0, 0));
    }

    sql(&admin, "DROP TRIGGER skip_ack ON system.outbox;").await;
    sql(
        &admin,
        "CREATE FUNCTION worker_job.erase_receipt_after_marker_fixture()
                  RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN
                    DELETE FROM worker_job.jobs WHERE outbox_id=NEW.id;
                    DELETE FROM worker_job.rejected WHERE outbox_id=NEW.id;
                    RETURN NEW;
                  END; $$;
                 GRANT DELETE ON worker_job.jobs, worker_job.rejected TO marker_fixture_worker;
                 CREATE TRIGGER erase_receipt_after_marker AFTER UPDATE OF dispatched_at
                   ON system.outbox FOR EACH ROW
                   WHEN (NEW.dispatched_at IS NOT NULL)
                   EXECUTE FUNCTION worker_job.erase_receipt_after_marker_fixture();",
    )
    .await;
    for id in [supported, unsupported] {
        let observed = intake.dispatch_one(id).await;
        assert!(
            matches!(observed, Err(Error::ReceiptNotRecorded)),
            "expected intact receipt or rollback, got {observed:?}"
        );
        assert_eq!(state(&admin).await, (0, 0, 0));
    }
    sql(
        &admin,
        "DROP TRIGGER erase_receipt_after_marker ON system.outbox;
                 DROP FUNCTION worker_job.erase_receipt_after_marker_fixture();
                 REVOKE DELETE ON worker_job.jobs, worker_job.rejected FROM marker_fixture_worker;",
    )
    .await;

    let twice = outbox(&admin, "token.discovered", TOKEN).await;
    let (a, b) = tokio::join!(intake.dispatch_one(supported), intake.dispatch_one(twice));
    assert!(matches!(
        (a.unwrap(), b.unwrap()),
        (Outcome::Recorded, Outcome::Duplicate) | (Outcome::Duplicate, Outcome::Recorded)
    ));
    assert_eq!(
        intake.dispatch_one(unsupported).await.unwrap(),
        Outcome::Quarantined
    );
    assert_eq!(intake.dispatch_one(supported).await.unwrap(), Outcome::Idle);
    assert_eq!(state(&admin).await, (1, 1, 3));
    let later = outbox(&admin, "token.discovered", TOKEN).await;
    sql(
        &admin,
        r#"UPDATE worker_job.jobs SET payload='{"type":"unrelated","v":1}'"#,
    )
    .await;
    assert!(matches!(
        intake.dispatch_one(later).await,
        Err(Error::ReceiptNotRecorded)
    ));
    assert_eq!(state(&admin).await, (1, 1, 3));
    let rejection: String =
        sqlx::query_scalar("SELECT code FROM worker_job.rejected WHERE outbox_id=$1")
            .bind(unsupported)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!(rejection, "invalid_event");
    // Independent drain cases, in the same explicitly disposable fixture.
    sql(
        &admin,
        "TRUNCATE worker_job.jobs, worker_job.rejected, system.outbox",
    )
    .await;
    let budget = |n| NonZeroU8::new(n).unwrap();
    assert!(matches!(
        intake.drain(budget(33)).await,
        Err(Error::InvalidDrainBudget)
    ));
    assert_eq!(
        intake.drain(budget(5)).await.unwrap(),
        DrainResult {
            committed: 0,
            stop: DrainStop::Empty
        },
    );
    let held = outbox(&admin, "token.discovered", TOKEN).await;
    outbox(&admin, "unknown", r#"{"type":"unknown","v":1}"#).await;
    outbox(&admin, "token.discovered", TOKEN).await;
    let mut locker = admin.begin().await.unwrap();
    sqlx::query("SELECT id FROM system.outbox WHERE id=$1 FOR UPDATE")
        .bind(held)
        .fetch_one(&mut *locker)
        .await
        .unwrap();

    sql(&admin, "UPDATE worker_job.control SET owner='legacy'").await;
    assert!(matches!(
        intake.drain(budget(2)).await,
        Err(Error::NotOwner)
    ));
    assert_eq!(state(&admin).await, (0, 0, 0));
    sql(&admin, "UPDATE worker_job.control SET owner='rust'").await;
    assert_eq!(
        intake.drain(budget(2)).await.unwrap(),
        DrainResult {
            committed: 2,
            stop: DrainStop::Budget
        },
    );
    assert_eq!(state(&admin).await, (1, 1, 2));
    assert_eq!(
        intake.drain(budget(2)).await.unwrap(),
        DrainResult {
            committed: 0,
            stop: DrainStop::Retry
        },
    );
    locker.rollback().await.unwrap();

    sql(
        &admin,
        "ALTER TABLE system.outbox ENABLE ROW LEVEL SECURITY;",
    )
    .await;
    assert!(matches!(intake.drain(budget(2)).await, Err(Error::Storage)));
    sql(
        &admin,
        "ALTER TABLE system.outbox DISABLE ROW LEVEL SECURITY;
                 CREATE TRIGGER skip_ack BEFORE UPDATE ON system.outbox
                   FOR EACH ROW EXECUTE FUNCTION worker_job.suppress_fixture();",
    )
    .await;
    assert!(matches!(
        intake.drain(budget(2)).await,
        Err(Error::SourceNotAcknowledged)
    ));
    assert_eq!(state(&admin).await, (1, 1, 2));
    sql(&admin, "DROP TRIGGER skip_ack ON system.outbox;").await;
    assert_eq!(
        intake.drain(budget(2)).await.unwrap(),
        DrainResult {
            committed: 1,
            stop: DrainStop::Empty
        },
    );
    assert_eq!(state(&admin).await, (1, 1, 3));
    worker.close().await;
    admin.close().await;
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn concurrent_drains_leave_one_receipt_per_source() {
    let admin = fixture("postgres").await;
    assert_eq!(state(&admin).await, (0, 0, 0));
    let mut ids = Vec::new();
    for suffix in 1..=10 {
        let payload = TOKEN.replace("0x1", &format!("0x{suffix:x}"));
        ids.push(outbox(&admin, "token.discovered", &payload).await);
    }
    let held = ids[0];
    let mut locker = admin.begin().await.unwrap();
    sqlx::query("SELECT id FROM system.outbox WHERE id=$1 FOR UPDATE")
        .bind(held)
        .fetch_one(&mut *locker)
        .await
        .unwrap();
    let (p, q, r) = tokio::join!(fixture(ROLE), fixture(ROLE), fixture(ROLE));
    let a = Intake::new(p, &TARGET.database, ROLE, "worker").unwrap();
    let b = Intake::new(q, &TARGET.database, ROLE, "worker").unwrap();
    let c = Intake::new(r, &TARGET.database, ROLE, "worker").unwrap();
    let budget = NonZeroU8::new(4).unwrap();
    assert!(matches!(a.drain(budget).await, Err(Error::NotOwner)));
    assert_eq!(state(&admin).await, (0, 0, 0));
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust' WHERE singleton",
    )
    .await;
    let (ar, br, cr) = tokio::join!(a.drain(budget), b.drain(budget), c.drain(budget));
    let rounds = [ar.unwrap(), br.unwrap(), cr.unwrap()];
    assert!(
        rounds
            .iter()
            .all(|r| r.committed <= 4 && r.stop != DrainStop::Empty)
    );
    assert!(rounds.iter().any(|r| r.stop == DrainStop::Retry));
    assert_eq!(rounds.iter().map(|r| r.committed).sum::<u8>(), 9);
    assert_eq!(state(&admin).await, (9, 0, 9));
    let unfinished: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM system.outbox WHERE dispatched_at IS NULL ORDER BY id")
            .fetch_all(&admin)
            .await
            .unwrap();
    assert_eq!(unfinished, [held]);
    locker.rollback().await.unwrap();
    assert_eq!(
        a.drain(budget).await.unwrap(),
        DrainResult {
            committed: 1,
            stop: DrainStop::Empty
        }
    );
    assert_eq!(state(&admin).await, (10, 0, 10));
    let paired: Vec<i64> = sqlx::query_scalar("SELECT source.id FROM system.outbox source JOIN worker_job.jobs receipt ON receipt.outbox_id=source.id AND receipt.payload=source.payload::text WHERE source.dispatched_at IS NOT NULL AND receipt.kind='enrich' AND receipt.state='queued' AND receipt.terminal_code IS NULL ORDER BY source.id")
        .fetch_all(&admin).await.unwrap();
    assert_eq!(paired, ids);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn oversized_source_topics_keep_pure_refusal_order() {
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(&admin, "UPDATE worker_job.control SET owner='rust'").await;
    let large_topic = "t".repeat(128 * 1024);
    let over_budget_payload = format!(r#"{{"x":"{}"}}"#, "p".repeat(17 * 1024));
    let inputs = [
        (large_topic.as_str(), TOKEN, "topic_mismatch"),
        ("", TOKEN, "topic_mismatch"),
        (&"é".repeat(17), TOKEN, "topic_mismatch"),
        (large_topic.as_str(), "{}", "invalid_event"),
        (
            large_topic.as_str(),
            over_budget_payload.as_str(),
            "payload_too_large",
        ),
    ];
    let mut expected = Vec::new();
    for (topic, payload, code) in inputs {
        expected.push((outbox(&admin, topic, payload).await, code.to_owned()));
    }
    assert_eq!(
        intake.dispatch_one(expected[0].0).await.unwrap(),
        Outcome::Quarantined
    );
    assert_eq!(
        intake.drain(NonZeroU8::new(8).unwrap()).await.unwrap(),
        DrainResult {
            committed: 4,
            stop: DrainStop::Empty
        },
    );
    assert_eq!(state(&admin).await, (0, 5, 5));
    let receipts: Vec<(i64, String)> = sqlx::query_as(
        "SELECT rejected.outbox_id,rejected.code FROM worker_job.rejected rejected
         JOIN system.outbox source ON source.id=rejected.outbox_id
         WHERE source.dispatched_at IS NOT NULL ORDER BY rejected.outbox_id",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(receipts, expected);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn aged_pending_sources_record_once_without_replaying_legacy_acks() {
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust' WHERE singleton",
    )
    .await;
    let old_pending = outbox(&admin, "token.discovered", TOKEN).await;
    let ack_only = outbox(&admin, "token.discovered", &TOKEN.replace("0x1", "0x2")).await;
    let fresh = outbox(&admin, "token.discovered", &TOKEN.replace("0x1", "0x3")).await;
    sqlx::query(
        "UPDATE system.outbox SET created_at=clock_timestamp()-interval '25 hours'
                 WHERE id=ANY($1)",
    )
    .bind(vec![old_pending, ack_only])
    .execute(&admin)
    .await
    .unwrap();
    sqlx::query("UPDATE system.outbox SET dispatched_at=created_at WHERE id=$1")
        .bind(ack_only)
        .execute(&admin)
        .await
        .unwrap();

    let budget = NonZeroU8::new(4).unwrap();
    let drained = intake.drain(budget).await.unwrap();
    assert_eq!(
        drained,
        DrainResult {
            committed: 2,
            stop: DrainStop::Empty
        }
    );
    assert_eq!(
        intake.drain(budget).await.unwrap(),
        DrainResult {
            committed: 0,
            stop: DrainStop::Empty
        },
    );
    let queued: Vec<i64> = sqlx::query_scalar(
        "SELECT o.id FROM system.outbox o JOIN worker_job.jobs j ON j.outbox_id=o.id
         WHERE o.dispatched_at IS NOT NULL AND j.state='queued' ORDER BY o.id",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(queued, [old_pending, fresh]);
    assert_eq!(state(&admin).await, (2, 0, 3));
    let legacy_has_no_native_receipts: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT 1 FROM worker_job.jobs WHERE outbox_id=$1)
             AND NOT EXISTS (SELECT 1 FROM worker_job.rejected WHERE outbox_id=$1)",
    )
    .bind(ack_only)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(legacy_has_no_native_receipts);
    sql(&admin,r#"INSERT INTO system.settings(key,value) VALUES('worker.outbox','{"batch":1,"poll_ms":71,"rebuild_window_s":10}')"#).await;
    let pending = outbox(&admin, "token.discovered", &TOKEN.replace("0x1", "0x4")).await;
    let wait = invictus_worker::intake::service::dispatch_pass(
        &intake,
        &invictus_worker::intake::DrainCancellation::new(),
    )
    .await
    .unwrap();
    assert_eq!(wait, Duration::from_millis(71));
    let done: bool =
        sqlx::query_scalar("SELECT dispatched_at IS NOT NULL FROM system.outbox WHERE id=$1")
            .bind(pending)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(done);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn enrich_lease_fences_the_sql_effect_and_terminal_marker() {
    use invictus_worker::intake::{MetadataObservation, StoreObservation};
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(&admin, "
      UPDATE worker_job.control SET owner='rust' WHERE singleton;
      CREATE TABLE asset.enrich_audit(token_id bigint,source text, actor text);
      CREATE FUNCTION asset.count_metadata_effect() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN INSERT INTO asset.enrich_audit VALUES (NEW.token_id,NEW.source,current_user); RETURN NEW; END; $$;
      CREATE TRIGGER count_metadata_effect AFTER INSERT OR UPDATE ON asset.metadata
        FOR EACH ROW EXECUTE FUNCTION asset.count_metadata_effect();
      INSERT INTO network.chains(chain_no,caip2,vm,slug,name,confirmations,reorg_window,sign_window_ms) VALUES (1,'eip155:56','evm','chain-1','Chain 1',1,1,1000),(2,'eip155:1','evm','chain-2','Chain 2',1,1,1000);
      INSERT INTO asset.tokens(token_id,chain_no,vm,standard,address) OVERRIDING SYSTEM VALUE VALUES
        (1,1,'evm','erc20',decode(repeat('ab',20),'hex')),(2,2,'evm','erc20',decode(repeat('ab',20),'hex'));
      GRANT USAGE ON SCHEMA network,asset TO marker_fixture_worker;
      GRANT SELECT ON network.chains,asset.tokens TO marker_fixture_worker;
      GRANT SELECT,INSERT,UPDATE ON asset.metadata TO marker_fixture_worker;
      GRANT INSERT ON asset.enrich_audit TO marker_fixture_worker;
      GRANT SELECT(attempts,due_at,lease_until,lease_owner,fence,last_error),
          UPDATE(attempts,lease_until,state,terminal_code,lease_owner,fence,last_error,finished_at)
        ON worker_job.jobs TO marker_fixture_worker;
    ").await;
    let obs = |value| {
        ["geckoterminal", "trust-wallet"].map(|source| MetadataObservation {
            source: source.into(),
            observed_at: 1_700_000_001,
            extra: serde_json::json!({"description":value}),
        })
    };
    let count = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM asset.metadata")
            .fetch_one(&admin)
            .await
            .unwrap()
    };
    let address = format!("0x{}", "ab".repeat(20));
    let sol = TOKEN.replace("eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
    outbox(&admin, "token.discovered", &sol).await;
    for (scope, address) in [
        ("eip155:56", address.as_str()),
        ("eip155:1", address.as_str()),
    ] {
        let raw = TOKEN.replace("eip155:8453", scope).replace("0x1", address);
        let id = outbox(&admin, "token.discovered", &raw).await;
        sqlx::query("UPDATE system.outbox SET created_at=now()-interval '25 hours' WHERE id=$1")
            .bind(id)
            .execute(&admin)
            .await
            .unwrap();
    }
    let got = intake.drain(NonZeroU8::new(4).unwrap()).await.unwrap();
    assert_eq!(got.committed, 3);
    let prior = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(
        (prior.caip2(), prior.address()),
        ("eip155:56", address.as_str())
    );
    sql(&admin,"UPDATE worker_job.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE state='leased'").await;
    let now = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(now.caip2(), "eip155:56");
    assert_eq!(
        intake
            .store_enrichment(prior, obs("stale-owner"))
            .await
            .unwrap(),
        StoreObservation::LeaseLost
    );
    assert_eq!(count().await, 0);
    sql(
        &admin,
        "
       CREATE FUNCTION worker_job.block_done() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN IF NEW.state='done' THEN RETURN NULL; ELSE RETURN NEW; END IF; END; $$;
       CREATE TRIGGER block_done BEFORE UPDATE ON worker_job.jobs
         FOR EACH ROW EXECUTE FUNCTION worker_job.block_done()
    ",
    )
    .await;
    assert!(matches!(
        intake.store_enrichment(now, obs("rolled-back")).await,
        Err(Error::ReceiptNotRecorded)
    ));
    assert_eq!(count().await, 0);
    sql(&admin,"DROP TRIGGER block_done ON worker_job.jobs;
               UPDATE worker_job.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE state='leased'").await;
    sql(
        &admin,
        "
      GRANT DELETE ON asset.metadata TO marker_fixture_worker;
      CREATE FUNCTION worker_job.erase_late_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         DELETE FROM asset.metadata WHERE token_id=1 AND source='trust-wallet';
         RETURN NULL;
       END; $$;
      CREATE CONSTRAINT TRIGGER erase_late_metadata AFTER UPDATE ON worker_job.jobs
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='done')
        EXECUTE FUNCTION worker_job.erase_late_metadata()
    ",
    )
    .await;
    let before_deferred = intake.claim_enrich().await.unwrap().unwrap();
    assert!(matches!(
        intake
            .store_enrichment(before_deferred, obs("deferred-rollback"))
            .await,
        Err(Error::ReceiptNotRecorded)
    ));
    assert_eq!(count().await, 0);
    sql(&admin,"DROP TRIGGER erase_late_metadata ON worker_job.jobs;
               REVOKE DELETE ON asset.metadata FROM marker_fixture_worker;
               UPDATE worker_job.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE state='leased'").await;
    let retry = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(
        intake.store_enrichment(retry, obs("bsc")).await.unwrap(),
        StoreObservation::Stored
    );
    sql(
        &admin,
        r#"INSERT INTO asset.metadata(token_id,source,extra,fetched_at) VALUES
        (2,'trust-wallet','{"description":"keep-newer"}',to_timestamp(1700000002))"#,
    )
    .await;
    let other = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(other.caip2(), "eip155:1");
    assert_eq!(
        intake.store_enrichment(other, obs("eth")).await.unwrap(),
        StoreObservation::Stored
    );
    assert!(intake.claim_enrich().await.unwrap().is_none());
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT token_id,extra->>'description' FROM asset.metadata ORDER BY token_id,source",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (1, "bsc".into()),
            (1, "bsc".into()),
            (2, "eth".into()),
            (2, "keep-newer".into())
        ]
    );
    let audit:Vec<(i64,String)>=sqlx::query_as(
        "SELECT token_id,source FROM asset.enrich_audit WHERE actor='marker_fixture_worker' ORDER BY token_id,source")
        .fetch_all(&admin).await.unwrap();
    assert_eq!(
        audit,
        [
            (1, "geckoterminal".into()),
            (1, "trust-wallet".into()),
            (2, "geckoterminal".into())
        ]
    );
    let states: Vec<(String, i32)> =
        sqlx::query_as("SELECT state,attempts FROM worker_job.jobs ORDER BY outbox_id")
            .fetch_all(&admin)
            .await
            .unwrap();
    assert_eq!(
        states,
        [("queued".into(), 0), ("done".into(), 4), ("done".into(), 1)]
    );

    use invictus_worker::intake::{DisplayAnswer, DisplayAnswers};
    sql(&admin, "GRANT UPDATE(due_at) ON worker_job.jobs TO marker_fixture_worker;
        INSERT INTO asset.tokens(token_id,chain_no,vm,standard,address) OVERRIDING SYSTEM VALUE VALUES (3,1,'evm','erc20',decode(repeat('cd',20),'hex'))").await;
    let raw = TOKEN
        .replace("eip155:8453", "eip155:56")
        .replace("0x1", &format!("0x{}", "cd".repeat(20)));
    for _ in 0..2 {
        outbox(&admin, "token.discovered", &raw).await;
    }
    assert_eq!(
        intake
            .drain(NonZeroU8::new(2).unwrap())
            .await
            .unwrap()
            .committed,
        2
    );
    let answers = |trust_wallet| DisplayAnswers {
        geckoterminal: DisplayAnswer::Observed {
            at: 1_700_000_001,
            extra: serde_json::json!({"description":"observed"}),
        },
        trust_wallet,
    };
    let stale = intake.claim_enrich().await.unwrap().unwrap();
    sql(
        &admin,
        "UPDATE worker_job.jobs SET lease_until=clock_timestamp() WHERE state='leased'",
    )
    .await;
    let current = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(
        intake
            .store_display(stale, answers(DisplayAnswer::Transient))
            .await
            .unwrap(),
        StoreObservation::LeaseLost
    );
    assert_eq!(
        intake
            .store_display(current, answers(DisplayAnswer::Transient))
            .await
            .unwrap(),
        StoreObservation::RetryScheduled
    );
    assert_eq!(count().await, 4);
    sql(
        &admin,
        "UPDATE worker_job.jobs SET due_at=clock_timestamp() WHERE state='queued' AND attempts=2",
    )
    .await;
    let retry = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(
        intake
            .store_display(retry, answers(DisplayAnswer::NotFound))
            .await
            .unwrap(),
        StoreObservation::Stored
    );
    assert_eq!(count().await, 5);
    assert!(intake.claim_enrich().await.unwrap().is_none());
}

#[cfg(feature = "solana-jupiter-enrich")]
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn jupiter_exact_solana_creation_metadata_and_lease_commit_atomically() {
    use invictus_worker::intake::{
        OtherSources, PreparedDisplayStatus as Seen, SolanaJupiterOutcome as Result,
    };

    const MAINNET: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    const OBSERVED: i64 = 1_793_900_000;
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(&admin, "
        UPDATE worker_job.control SET owner='rust' WHERE singleton;
        INSERT INTO network.chains(chain_no,caip2,vm,slug,name,confirmations,reorg_window,sign_window_ms) VALUES
          (1,'eip155:8453','evm','chain-1','Chain 1',1,1,1000),(2,'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','svm','chain-2','Chain 2',1,1,1000),(3,'solana:fixture-dev','svm','chain-3','Chain 3',1,1,1000);
        INSERT INTO asset.tokens(token_id,chain_no,vm,standard,address,created_on_chain_at) OVERRIDING SYSTEM VALUE VALUES
          (1,1,'evm','erc20',decode(repeat('ab',20),'hex'),NULL),
          (7,2,'svm','spl',decode(repeat('07',32),'hex'),NULL),
          (8,2,'svm','spl',decode(repeat('08',32),'hex'),'2024-10-01 01:02:03.123456+00'),
          (9,2,'svm','spl',decode(repeat('09',32),'hex'),NULL),
          (10,2,'svm','spl',decode(repeat('0a',32),'hex'),NULL),
          (37,3,'svm','spl',decode(repeat('07',32),'hex'),NULL);
        GRANT USAGE ON SCHEMA network,asset TO marker_fixture_worker;
        GRANT SELECT ON network.chains,asset.tokens TO marker_fixture_worker;
        GRANT UPDATE(created_on_chain_at) ON asset.tokens TO marker_fixture_worker;
        GRANT SELECT,INSERT,UPDATE ON asset.metadata TO marker_fixture_worker;
        GRANT SELECT(attempts,due_at,lease_until,lease_owner,fence,last_error),
          UPDATE(attempts,lease_until,state,terminal_code,lease_owner,fence,last_error,finished_at)
          ON worker_job.jobs TO marker_fixture_worker;
    ").await;
    let mint = |n: u8| bs58::encode([n; 32]).into_string();
    let submit = |chain: &str, token: &str| {
        serde_json::json!({
        "type":"token.discovered","v":1,"chain":chain,"token":token,"block":{"number":10,"hash":"0xabc"}
    }).to_string()
    };
    let other = outbox(
        &admin,
        "token.discovered",
        &submit("solana:fixture-dev", &mint(7)),
    )
    .await;
    let evm = outbox(
        &admin,
        "token.discovered",
        &submit("eip155:8453", &format!("0x{}", "ab".repeat(20))),
    )
    .await;
    let mut ids = Vec::new();
    for n in 7..=10 {
        ids.push(outbox(&admin, "token.discovered", &submit(MAINNET, &mint(n))).await);
    }
    assert_eq!(
        intake
            .drain(NonZeroU8::new(8).unwrap())
            .await
            .unwrap()
            .committed,
        6
    );
    let not_found = || OtherSources {
        geckoterminal: Seen::WitnessedNotFound,
        trust_wallet: Seen::WitnessedNotFound,
    };
    let unavailable = || OtherSources {
        geckoterminal: Seen::OtherOrUnknown,
        trust_wallet: Seen::WitnessedNotFound,
    };
    let incumbent = serde_json::json!([
        {"id":mint(7),"launchpad":"pump.fun","createdAt":"2025-01-02T03:04:05Z"},
        {"id":"lookalike"}
    ])
    .to_string();
    let stale = expect_solana_lease(&intake).await;
    assert_eq!(stale.mint(), mint(7));
    let wrong =
        serde_json::json!([{"id":mint(7).to_lowercase(),"launchpad":"lookalike"}]).to_string();
    assert_eq!(
        intake
            .store_solana_jupiter(&stale, wrong.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::NoEffect
    );
    assert_eq!(
        intake
            .store_solana_jupiter(&stale, incumbent.as_bytes(), OBSERVED, unavailable())
            .await
            .unwrap(),
        Result::NoEffect
    );
    let silent =
        serde_json::json!([{"id":mint(7),"firstPool":{"createdAt":"2024-01-02T03:04:05Z"}}])
            .to_string();
    assert_eq!(
        intake
            .store_solana_jupiter(&stale, silent.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::NoEffect
    );
    let untouched: bool = sqlx::query_scalar(
        "SELECT state='leased' AND attempts=1 AND (SELECT count(*) FROM asset.metadata)=0
        AND (SELECT created_on_chain_at IS NULL FROM asset.tokens WHERE token_id=7)
        FROM worker_job.jobs WHERE outbox_id=$1",
    )
    .bind(ids[0])
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(untouched);
    sql(&admin,"UPDATE worker_job.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE state='leased';").await;
    let fresh = expect_solana_lease(&intake).await;
    assert_eq!(
        intake
            .store_solana_jupiter(&stale, incumbent.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::LeaseLost
    );
    assert_eq!(
        intake
            .store_solana_jupiter(&fresh, incumbent.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::Stored
    );
    assert_eq!(
        intake
            .store_solana_jupiter(&fresh, incumbent.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::LeaseLost
    );
    let exact: bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM asset.tokens t JOIN asset.metadata m USING(token_id)
       WHERE token_id=7 AND t.created_on_chain_at='2025-01-02T03:04:05Z' AND m.source='jupiter'
       AND m.extra=jsonb_build_object('launchpad','pump.fun') AND m.fetched_at=to_timestamp(1793900000))
       AND (SELECT created_on_chain_at IS NULL FROM asset.tokens WHERE token_id=37)
       AND (SELECT state='done' AND attempts=2 FROM worker_job.jobs WHERE outbox_id=$1)")
       .bind(ids[0]).fetch_one(&admin).await.unwrap();
    assert!(exact);

    sql(&admin,"INSERT INTO asset.metadata(token_id,source,extra,fetched_at) VALUES(8,'jupiter','{\"launchpad\":\"already-newer\"}',to_timestamp(1793900001));").await;
    let newer = expect_solana_lease(&intake).await;
    let older =
        serde_json::json!([{"id":mint(8),"launchpad":"older","createdAt":"2025-01-02T03:04:05Z"}])
            .to_string();
    assert_eq!(
        intake
            .store_solana_jupiter(&newer, older.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::Superseded
    );
    let unchanged: bool=sqlx::query_scalar("SELECT created_on_chain_at='2024-10-01T01:02:03.123456Z'
       AND extra->>'launchpad'='already-newer' FROM asset.tokens JOIN asset.metadata USING(token_id) WHERE token_id=8")
       .fetch_one(&admin).await.unwrap();
    assert!(unchanged);

    let launch_only = expect_solana_lease(&intake).await;
    let with_pool=serde_json::json!([{"id":mint(9),"launchpad":"pump.fun","firstPool":{"createdAt":"2024-01-02T03:04:05Z"}}]).to_string();
    sql(&admin,"GRANT DELETE ON asset.metadata TO marker_fixture_worker;
      CREATE FUNCTION worker_job.delete_jupiter_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.state='done' THEN DELETE FROM asset.metadata WHERE token_id=9 AND source='jupiter'; END IF;
        RETURN NEW; END; $$;
      CREATE CONSTRAINT TRIGGER erase_jupiter AFTER UPDATE ON worker_job.jobs
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION worker_job.delete_jupiter_fixture();").await;
    assert!(matches!(
        intake
            .store_solana_jupiter(&launch_only, with_pool.as_bytes(), OBSERVED, not_found())
            .await,
        Err(Error::ReceiptNotRecorded)
    ));
    let rolled_back: bool=sqlx::query_scalar("SELECT state='leased' AND NOT EXISTS(SELECT FROM asset.metadata WHERE token_id=9)
      AND (SELECT created_on_chain_at IS NULL FROM asset.tokens WHERE token_id=9) FROM worker_job.jobs WHERE outbox_id=$1")
      .bind(ids[2]).fetch_one(&admin).await.unwrap();
    assert!(rolled_back);
    sql(&admin,"DROP TRIGGER erase_jupiter ON worker_job.jobs; REVOKE DELETE ON asset.metadata FROM marker_fixture_worker;").await;
    assert_eq!(
        intake
            .store_solana_jupiter(&launch_only, with_pool.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::Stored
    );

    let age_only = expect_solana_lease(&intake).await;
    let age = serde_json::json!([{"id":mint(10),"createdAt":"2025-01-03T00:00:00Z"}]).to_string();
    assert_eq!(
        intake
            .store_solana_jupiter(&age_only, age.as_bytes(), OBSERVED, not_found())
            .await
            .unwrap(),
        Result::Stored
    );
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        invictus_worker::intake::SolanaJupiterClaim::Empty
    ));
    assert_eq!(
        intake.claim_enrich().await.unwrap().unwrap().caip2(),
        "eip155:8453"
    );
    let final_state: bool = sqlx::query_scalar(
        "SELECT
      (SELECT created_on_chain_at IS NULL FROM asset.tokens WHERE token_id=9)
      AND (SELECT created_on_chain_at='2025-01-03T00:00:00Z' FROM asset.tokens WHERE token_id=10)
      AND NOT EXISTS(SELECT FROM asset.metadata WHERE token_id=10)
      AND (SELECT state='queued' FROM worker_job.jobs WHERE outbox_id=$1)
      AND (SELECT state='leased' FROM worker_job.jobs WHERE outbox_id=$2)",
    )
    .bind(other)
    .bind(evm)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(final_state);

    use invictus_worker::intake::{DisplayAnswer, DisplayAnswers, JupiterRead, StoreObservation};
    let case: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/launch.json")).unwrap();
    sql(&admin,"INSERT INTO asset.tokens(token_id,chain_no,vm,standard,address) OVERRIDING SYSTEM VALUE VALUES(11,2,'svm','spl',decode(repeat('0b',32),'hex'));
        GRANT UPDATE(due_at) ON worker_job.jobs TO marker_fixture_worker;").await;
    let new_id = outbox(&admin, "token.discovered", &submit(MAINNET, &mint(11))).await;
    intake.drain(NonZeroU8::new(8).unwrap()).await.unwrap();
    let display = || DisplayAnswers {
        geckoterminal: DisplayAnswer::Observed {
            at: OBSERVED,
            extra: case["rows"][0]["extra"].clone(),
        },
        trust_wallet: DisplayAnswer::Observed {
            at: OBSERVED,
            extra: case["rows"][1]["extra"].clone(),
        },
    };
    let pending = expect_solana_lease(&intake).await;
    assert_eq!(
        intake
            .store_solana_results(&pending, display(), JupiterRead::Transient, OBSERVED)
            .await
            .unwrap(),
        StoreObservation::RetryScheduled
    );
    let intact: bool =
        sqlx::query_scalar("SELECT NOT EXISTS(SELECT FROM asset.metadata WHERE token_id=11)")
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(intact);
    sqlx::query("UPDATE worker_job.jobs SET due_at=clock_timestamp() WHERE outbox_id=$1")
        .bind(new_id)
        .execute(&admin)
        .await
        .unwrap();
    let active = expect_solana_lease(&intake).await;
    let launch = case["launch"].to_string();
    assert_eq!(
        intake
            .store_solana_results(
                &active,
                display(),
                JupiterRead::Body(launch.as_bytes()),
                OBSERVED
            )
            .await
            .unwrap(),
        StoreObservation::Stored
    );
    let rows_match:bool=sqlx::query_scalar("SELECT
        (SELECT created_on_chain_at=$1::text::timestamptz FROM asset.tokens WHERE token_id=11)
        AND (SELECT count(*)=3 AND bool_and($2::text::jsonb @> jsonb_build_array(jsonb_build_object('source',source,'extra',extra)))
            FROM asset.metadata WHERE token_id=11) AND (SELECT state='done' FROM worker_job.jobs WHERE outbox_id=$3)")
        .bind(case["created"].as_str().unwrap()).bind(case["rows"].to_string()).bind(new_id).fetch_one(&admin).await.unwrap();
    assert!(rows_match);
    // A discovered mint can reach the queue before the token row is committed.
    outbox(&admin, "token.discovered", &submit(MAINNET, &mint(12))).await;
    intake.drain(NonZeroU8::new(8).unwrap()).await.unwrap();
    let missing = expect_solana_lease(&intake).await;
    assert_eq!(
        intake
            .store_solana_results(&missing, display(), JupiterRead::Missing, OBSERVED)
            .await
            .unwrap(),
        StoreObservation::RetryScheduled
    );
}

#[cfg(feature = "solana-jupiter-enrich")]
async fn expect_solana_lease(intake: &Intake) -> invictus_worker::intake::SolanaEnrichLease {
    use invictus_worker::intake::SolanaJupiterClaim;
    match intake.claim_solana_jupiter().await.unwrap() {
        SolanaJupiterClaim::Claimed { lease, parked: 0 } => lease,
        other => panic!("expected one lease without unrelated park: {other:?}"),
    }
}

#[cfg(feature = "solana-jupiter-enrich")]
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn solana_claim_parks_bad_historical_receipts_in_bounded_passes() {
    use invictus_worker::intake::SolanaJupiterClaim;
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust' WHERE singleton;
        GRANT SELECT(attempts,due_at,lease_until,lease_owner,fence,last_error),
          UPDATE(attempts,lease_until,state,terminal_code,lease_owner,fence,last_error,finished_at)
          ON worker_job.jobs TO marker_fixture_worker;",
    )
    .await;
    let mint = bs58::encode([7; 32]).into_string();
    let mainnet = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    let payload = serde_json::json!({
        "type":"token.discovered","v":1,"chain":mainnet,"token":mint,"block":{"number":10}
    })
    .to_string();
    // Administrator-seeded inconsistent historical receipts, not external inputs.
    sqlx::query(
        "INSERT INTO worker_job.jobs(kind,key,outbox_id,payload,state,due_at)
      SELECT 'enrich','legacy-inconsistent-'||id,id,$1,'queued',clock_timestamp()-interval '2 hours'
      FROM generate_series(101,109) id",
    )
    .bind(&payload)
    .execute(&admin)
    .await
    .unwrap();
    let good = outbox(&admin, "token.discovered", &payload).await;
    assert_eq!(intake.dispatch_one(good).await.unwrap(), Outcome::Recorded);
    let good_payload: String =
        sqlx::query_scalar("SELECT payload FROM worker_job.jobs WHERE outbox_id=$1")
            .bind(good)
            .fetch_one(&admin)
            .await
            .unwrap();
    sqlx::query("INSERT INTO worker_job.jobs(kind,key,outbox_id,payload,state,attempts,due_at,lease_until,lease_owner,fence)
      VALUES ('enrich','future',201,$1,'queued',1,clock_timestamp()+interval '1 hour',NULL,NULL,0),
             ('enrich','active',202,$1,'leased',1,clock_timestamp()-interval '2 hours',clock_timestamp()+interval '1 hour',gen_random_uuid(),1),
             ('enrich','active-final',203,$1,'leased',5,clock_timestamp()-interval '2 hours',clock_timestamp()+interval '1 hour',gen_random_uuid(),1),
             ('enrich','other-solana',204,$2,'queued',0,clock_timestamp()-interval '2 hours',NULL,NULL,0),
             ('enrich','other-evm',205,$3,'queued',0,clock_timestamp()-interval '2 hours',NULL,NULL,0),
             ('enrich','non-mint',206,$4,'queued',0,clock_timestamp()-interval '2 hours',NULL,NULL,0)")
      .bind(&payload).bind(payload.replace(mainnet,"solana:fixture-dev"))
      .bind(payload.replace(mainnet,"eip155:8453"))
      .bind(payload.replace(&mint,"native"))
      .execute(&admin).await.unwrap();
    let read_controls = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT row(j.*)::text FROM worker_job.jobs j
          WHERE outbox_id BETWEEN 201 AND 206 ORDER BY outbox_id",
        )
        .fetch_all(&admin)
        .await
        .unwrap()
    };
    let controls = read_controls().await;
    assert_eq!(controls.len(), 6);
    sql(&admin,"CREATE FUNCTION worker_job.fixture_corrupt_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.outbox_id=TG_ARGV[0]::bigint AND NEW.state='dead' AND NEW.terminal_code='corrupt_job' THEN
        UPDATE worker_job.jobs SET terminal_code='timeout' WHERE outbox_id=NEW.outbox_id;
      END IF; RETURN NEW; END; $$;
      CREATE CONSTRAINT TRIGGER fixture_terminal AFTER UPDATE ON worker_job.jobs
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION worker_job.fixture_corrupt_terminal('105');").await;
    assert!(matches!(
        intake.claim_solana_jupiter().await,
        Err(Error::ReceiptNotRecorded)
    ));
    let unchanged: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs
      WHERE outbox_id BETWEEN 101 AND 109 AND payload=$1
        AND state='queued' AND attempts=0 AND terminal_code IS NULL",
    )
    .bind(&payload)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(unchanged, 9);
    sql(&admin, "DROP TRIGGER fixture_terminal ON worker_job.jobs;").await;
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        SolanaJupiterClaim::Progress { parked } if parked.get() == 8
    ));
    let parked: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs
      WHERE outbox_id BETWEEN 101 AND 108 AND payload=$1
        AND state='dead' AND attempts=0 AND terminal_code='corrupt_job' AND lease_until IS NULL",
    )
    .bind(&payload)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(parked, 8);
    let a = admin.begin().await.unwrap();
    let mut a = a;
    sqlx::query("SELECT 1 FROM worker_job.jobs WHERE outbox_id=$1 OR outbox_id=109 FOR UPDATE")
        .bind(good)
        .fetch_all(&mut *a)
        .await
        .unwrap();
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        SolanaJupiterClaim::Retry
    ));
    a.rollback().await.unwrap();

    sql(&admin,"CREATE CONSTRAINT TRIGGER fixture_terminal AFTER UPDATE ON worker_job.jobs
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION worker_job.fixture_corrupt_terminal('109');").await;
    assert!(matches!(
        intake.claim_solana_jupiter().await,
        Err(Error::ReceiptNotRecorded)
    ));
    let reverted: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs
      WHERE ((outbox_id=$1 AND payload=$3) OR (outbox_id=109 AND payload=$2))
        AND state='queued' AND attempts=0 AND terminal_code IS NULL AND lease_until IS NULL",
    )
    .bind(good)
    .bind(&payload)
    .bind(&good_payload)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(reverted, 2);
    sql(&admin, "DROP TRIGGER fixture_terminal ON worker_job.jobs;").await;
    match intake.claim_solana_jupiter().await.unwrap() {
        SolanaJupiterClaim::Claimed { lease, parked: 1 } => assert_eq!(lease.mint(), mint),
        other => panic!("expected a valid lease plus the last parked receipt: {other:?}"),
    }
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        SolanaJupiterClaim::Empty
    ));
    let done: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs
      WHERE outbox_id BETWEEN 101 AND 109 AND payload=$1
        AND state='dead' AND attempts=0 AND terminal_code='corrupt_job' AND lease_until IS NULL",
    )
    .bind(&payload)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(done, 9);
    let valid: bool=sqlx::query_scalar("SELECT state='leased' AND attempts=1
      AND terminal_code IS NULL AND lease_until>clock_timestamp() FROM worker_job.jobs WHERE outbox_id=$1")
      .bind(good).fetch_one(&admin).await.unwrap();
    assert!(valid);
    assert_eq!(read_controls().await, controls);
    assert_eq!(state(&admin).await, (16, 0, 1));
}

#[cfg(feature = "solana-jupiter-enrich")]
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn expired_final_enrichment_leases_park_without_replay() {
    use invictus_worker::intake::{
        MetadataObservation, OtherSources, PreparedDisplayStatus, SolanaJupiterClaim,
        SolanaJupiterOutcome, StoreObservation,
    };
    use std::num::NonZeroU8;

    const SOLANA: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust';
         GRANT SELECT(attempts,due_at,lease_until,lease_owner,fence,last_error),
          UPDATE(attempts,lease_until,state,terminal_code,lease_owner,fence,last_error,finished_at)
           ON worker_job.jobs TO marker_fixture_worker;
         INSERT INTO network.chains(chain_no,caip2,vm,slug,name,confirmations,reorg_window,sign_window_ms) VALUES (1,'eip155:8453','evm','chain-1','Chain 1',1,1,1000),
           (2,'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','svm','chain-2','Chain 2',1,1,1000);
         INSERT INTO asset.tokens(token_id,chain_no,vm,standard,address,created_on_chain_at) OVERRIDING SYSTEM VALUE VALUES (1,1,'evm','erc20',decode(repeat('02',20),'hex'),NULL),
           (2,2,'svm','spl',decode(repeat('04',32),'hex'),NULL);
         GRANT USAGE ON SCHEMA network,asset TO marker_fixture_worker;
         GRANT SELECT ON network.chains,asset.tokens TO marker_fixture_worker;
         GRANT UPDATE(created_on_chain_at) ON asset.tokens TO marker_fixture_worker;
         GRANT SELECT,INSERT,UPDATE ON asset.metadata TO marker_fixture_worker;",
    ).await;
    let event = |chain: &str, token: String| {
        serde_json::json!({
            "type":"token.discovered","v":1,"chain":chain,"token":token,"block":{"number":10}
        })
        .to_string()
    };
    let evm = |n: u8| format!("0x{}", format!("{n:02x}").repeat(20));
    let svm = |n: u8| bs58::encode([n; 32]).into_string();
    let mut ids = Vec::new();
    for payload in [
        event("eip155:8453", evm(1)),
        event("eip155:8453", evm(2)),
        event(SOLANA, svm(3)),
        event(SOLANA, svm(4)),
        event("solana:fixture-dev", svm(5)),
        event(SOLANA, svm(6)),
    ] {
        ids.push(outbox(&admin, "token.discovered", &payload).await);
    }
    assert_eq!(
        intake
            .drain(NonZeroU8::new(8).unwrap())
            .await
            .unwrap()
            .committed,
        6
    );
    sql(&admin, "UPDATE worker_job.jobs SET attempts=4;").await;
    sqlx::query("UPDATE worker_job.jobs SET attempts=5,state='leased',lease_owner=gen_random_uuid(),fence=1,
       lease_until=clock_timestamp()-interval '1 second' WHERE outbox_id=$1")
        .bind(ids[4]).execute(&admin).await.unwrap();
    sqlx::query("UPDATE worker_job.jobs SET attempts=5 WHERE outbox_id=$1")
        .bind(ids[5])
        .execute(&admin)
        .await
        .unwrap();
    let expired_evm = intake.claim_enrich().await.unwrap().unwrap();
    let active_evm = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(expired_evm.address(), evm(1));
    assert_eq!(active_evm.address(), evm(2));
    let SolanaJupiterClaim::Claimed {
        lease: expired_sol,
        parked: 0,
    } = intake.claim_solana_jupiter().await.unwrap()
    else {
        panic!("fifth Solana lease")
    };
    let SolanaJupiterClaim::Claimed {
        lease: active_sol,
        parked: 0,
    } = intake.claim_solana_jupiter().await.unwrap()
    else {
        panic!("second fifth Solana lease")
    };
    assert_eq!(expired_sol.mint(), svm(3));
    assert_eq!(active_sol.mint(), svm(4));
    sqlx::query(
        "UPDATE worker_job.jobs SET lease_until=clock_timestamp()-interval '1 second'
       WHERE outbox_id=ANY($1)",
    )
    .bind(&[ids[0], ids[2]][..])
    .execute(&admin)
    .await
    .unwrap();

    // A concurrent lock does not transform an expired fifth into a false idle report.
    let mut held = admin.begin().await.unwrap();
    sqlx::query("SELECT key FROM worker_job.jobs WHERE outbox_id=$1 FOR UPDATE")
        .bind(ids[2])
        .execute(&mut *held)
        .await
        .unwrap();
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        SolanaJupiterClaim::Retry
    ));
    held.rollback().await.unwrap();

    // Post-deferred mismatch must roll back the terminal transition as well.
    sql(&admin, "CREATE FUNCTION worker_job.rewrite_expiry() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN UPDATE worker_job.jobs SET terminal_code='timeout' WHERE outbox_id=NEW.outbox_id; RETURN NULL; END; $$;
      CREATE CONSTRAINT TRIGGER rewrite_expiry AFTER UPDATE ON worker_job.jobs
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.terminal_code='final_lease_expired')
        EXECUTE FUNCTION worker_job.rewrite_expiry();").await;
    for which in [false, true] {
        let failed = if which {
            matches!(
                intake.claim_solana_jupiter().await,
                Err(Error::ReceiptNotRecorded)
            )
        } else {
            matches!(intake.claim_enrich().await, Err(Error::ReceiptNotRecorded))
        };
        assert!(failed);
    }
    let expired_before: Vec<(i64, String, String, i32, String, Option<String>)> = sqlx::query_as(
        "SELECT outbox_id,key,payload,attempts,due_at::text,lease_until::text
         FROM worker_job.jobs WHERE outbox_id=ANY($1) AND state='leased' AND terminal_code IS NULL
         ORDER BY outbox_id",
    )
    .bind(&[ids[0], ids[2]][..])
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(expired_before.len(), 2);
    sql(&admin, "DROP TRIGGER rewrite_expiry ON worker_job.jobs;").await;

    assert!(intake.claim_enrich().await.unwrap().is_none());
    let SolanaJupiterClaim::Progress { parked } = intake.claim_solana_jupiter().await.unwrap()
    else {
        panic!("durable final-attempt progress")
    };
    assert_eq!(parked.get(), 1);
    assert!(matches!(
        intake.claim_solana_jupiter().await.unwrap(),
        SolanaJupiterClaim::Empty
    ));
    let expired_after: Vec<(i64, String, String, i32, String, Option<String>)> = sqlx::query_as(
        "SELECT outbox_id,key,payload,attempts,due_at::text,lease_until::text
         FROM worker_job.jobs WHERE outbox_id=ANY($1) AND state='dead'
           AND terminal_code='final_lease_expired' ORDER BY outbox_id",
    )
    .bind(&[ids[0], ids[2]][..])
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(
        expired_after,
        expired_before
            .into_iter()
            .map(|mut row| {
                row.5 = None;
                row
            })
            .collect::<Vec<_>>()
    );

    let observation = || {
        ["geckoterminal", "trust-wallet"].map(|source| MetadataObservation {
            source: source.into(),
            observed_at: 1_700_000_001,
            extra: serde_json::json!({"description":"fixture"}),
        })
    };
    let jupiter = |mint: &str| serde_json::json!([{"id":mint,"launchpad":"fixture"}]).to_string();
    let not_found = || OtherSources {
        geckoterminal: PreparedDisplayStatus::WitnessedNotFound,
        trust_wallet: PreparedDisplayStatus::WitnessedNotFound,
    };
    assert_eq!(
        intake
            .store_enrichment(expired_evm, observation())
            .await
            .unwrap(),
        StoreObservation::LeaseLost
    );
    assert_eq!(
        intake
            .store_solana_jupiter(
                &expired_sol,
                jupiter(expired_sol.mint()).as_bytes(),
                1_700_000_001,
                not_found()
            )
            .await
            .unwrap(),
        SolanaJupiterOutcome::LeaseLost
    );
    let effects: i64 = sqlx::query_scalar("SELECT count(*) FROM asset.metadata")
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(effects, 0);
    assert_eq!(
        intake
            .store_enrichment(active_evm, observation())
            .await
            .unwrap(),
        StoreObservation::Stored
    );
    assert_eq!(
        intake
            .store_solana_jupiter(
                &active_sol,
                jupiter(active_sol.mint()).as_bytes(),
                1_700_000_001,
                not_found()
            )
            .await
            .unwrap(),
        SolanaJupiterOutcome::Stored
    );
    let final_rows: Vec<(String, i32, Option<String>, bool)> = sqlx::query_as(
        "SELECT state,attempts,terminal_code,lease_until IS NULL
         FROM worker_job.jobs ORDER BY outbox_id",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(
        final_rows,
        [
            ("dead".into(), 5, Some("final_lease_expired".into()), true),
            ("done".into(), 5, None, true),
            ("dead".into(), 5, Some("final_lease_expired".into()), true),
            ("done".into(), 5, None, true),
            ("leased".into(), 5, None, false),
            ("queued".into(), 5, None, true),
        ]
    );

    let mut tail_ids = Vec::new();
    for n in 10..20 {
        tail_ids.push(outbox(&admin, "token.discovered", &event(SOLANA, svm(n))).await);
    }
    assert_eq!(
        intake
            .drain(NonZeroU8::new(16).unwrap())
            .await
            .unwrap()
            .committed,
        10
    );
    sqlx::query(
        "UPDATE worker_job.jobs SET attempts=5,state='leased',lease_owner=gen_random_uuid(),fence=1,
          lease_until=clock_timestamp()-interval '1 second' WHERE outbox_id=ANY($1)",
    )
    .bind(&tail_ids[..9])
    .execute(&admin)
    .await
    .unwrap();
    let SolanaJupiterClaim::Progress { parked } = intake.claim_solana_jupiter().await.unwrap()
    else {
        panic!("a full expiry pass must not lease a ninth row");
    };
    assert_eq!(parked.get(), 8);
    let remaining: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs WHERE outbox_id=ANY($1) AND state='leased'",
    )
    .bind(&tail_ids[..9])
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(remaining, 1);
    let SolanaJupiterClaim::Claimed { lease, parked } =
        intake.claim_solana_jupiter().await.unwrap()
    else {
        panic!("remaining expiry and queued known mint must fit the next pass");
    };
    assert_eq!(parked, 1);
    assert_eq!(lease.mint(), svm(19));
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires the explicitly seeded disposable PostgreSQL fixture"]
async fn evm_claim_parks_corrupt_historical_receipts_without_blocking_bsc() {
    let admin = fixture("postgres").await;
    let worker = fixture(ROLE).await;
    let intake = Intake::new(worker, &TARGET.database, ROLE, "worker").unwrap();
    sql(
        &admin,
        "UPDATE worker_job.control SET owner='rust' WHERE singleton;
         GRANT SELECT(attempts,due_at,lease_until,lease_owner,fence,last_error),
          UPDATE(attempts,lease_until,state,terminal_code,lease_owner,fence,last_error,finished_at)
          ON worker_job.jobs TO marker_fixture_worker;",
    )
    .await;
    let payload = serde_json::json!({
        "type":"token.discovered","v":1,"chain":"eip155:56",
        "token": "0x".to_owned() + &"12".repeat(20), "block":{"number":10}
    })
    .to_string();
    sqlx::query(
        "INSERT INTO worker_job.jobs(kind,key,outbox_id,payload,state,due_at)
         SELECT 'enrich','bad-historical-key-'||id,id,$1,'queued',clock_timestamp()-interval '1 hour'
         FROM generate_series(101,109) id",
    ).bind(&payload).execute(&admin).await.unwrap();
    let source = outbox(&admin, "token.discovered", &payload).await;
    assert_eq!(
        intake.dispatch_one(source).await.unwrap(),
        Outcome::Recorded
    );

    let parked = || async {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM worker_job.jobs
          WHERE outbox_id BETWEEN 101 AND 109 AND attempts=0 AND state='dead'
            AND lease_until IS NULL AND terminal_code='corrupt_job'",
        )
        .fetch_one(&admin)
        .await
        .unwrap()
    };

    sql(&admin, "CREATE FUNCTION worker_job.fixture_change_parked() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.outbox_id=105 AND NEW.state='dead' AND NEW.terminal_code='corrupt_job' THEN
        UPDATE worker_job.jobs SET terminal_code='timeout' WHERE outbox_id=NEW.outbox_id;
      END IF; RETURN NEW; END; $$;
      CREATE CONSTRAINT TRIGGER fixture_change_parked AFTER UPDATE ON worker_job.jobs
       DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION worker_job.fixture_change_parked();").await;
    assert!(matches!(
        intake.claim_enrich().await,
        Err(Error::ReceiptNotRecorded)
    ));
    assert_eq!(parked().await, 0);
    sql(
        &admin,
        "DROP TRIGGER fixture_change_parked ON worker_job.jobs;",
    )
    .await;

    assert!(intake.claim_enrich().await.unwrap().is_none());
    assert_eq!(parked().await, 8);
    let lease = intake.claim_enrich().await.unwrap().unwrap();
    assert_eq!(lease.caip2(), "eip155:56");
    assert_eq!(lease.address(), "0x".to_owned() + &"12".repeat(20));
    assert_eq!(parked().await, 9);
    let attempts: i32 =
        sqlx::query_scalar("SELECT attempts FROM worker_job.jobs WHERE outbox_id=$1")
            .bind(source)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!(attempts, 1);
}
