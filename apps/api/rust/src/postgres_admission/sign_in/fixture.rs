use super::*;
use crate::admission::Basis;
use serde::Deserialize;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{fs::File, io::Read, net::Ipv4Addr, time::Duration};

const DB: &str = "invictus_auth_owner_witness_fixture";
const EXPECTED: &str = "00000000-0000-4000-8000-000000000001";
const DEVICE: &str = "native-sqlx-staging-proof";

#[derive(Deserialize)]
struct Fixture {
    audience: String,
    jwks: serde_json::Value,
    valid: Vec<String>,
    invalid: Vec<String>,
    expired: String,
}

fn fixture() -> Fixture {
    let path =
        std::env::var_os("INVICTUS_PRIVY_TEST_FIXTURE").expect("independent local P256 specimen");
    let mut bytes = Vec::new();
    File::open(path)
        .unwrap()
        .take(128 * 1024 + 1)
        .read_to_end(&mut bytes)
        .unwrap();
    assert!(bytes.len() <= 128 * 1024);
    let fixture: Fixture = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(fixture.audience, "invictus-local-verifier-fixture");
    fixture
}

async fn pool(role: &str) -> PgPool {
    assert!(!std::env::vars_os().any(|(key, _)| key.to_string_lossy().starts_with("PG")));
    let port = std::env::var("INVICTUS_JOINED_OWNER_TEST_PORT")
        .unwrap()
        .parse::<u16>()
        .unwrap();
    assert!(port > 1024);
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(
            PgConnectOptions::new_without_pgpass()
                .host("127.0.0.1")
                .hostaddr(Ipv4Addr::LOCALHOST)
                .port(port)
                .database(DB)
                .username(role)
                .ssl_mode(PgSslMode::Disable),
        )
        .await
        .unwrap();
    let guarded: bool = sqlx::query_scalar(
        "SELECT session_user::text=$1 AND current_user::text=$1 AND current_database()=$2
             AND inet_server_port()=$3 AND host(inet_server_addr())='127.0.0.1'
             AND current_setting('server_version_num')='170012'
             AND current_setting('invictus.sign_in_staging_fixture',true)='privy-es256-open-stage-v1'",
    ).bind(role).bind(DB).bind(i32::from(port)).fetch_one(&pool).await.unwrap();
    assert!(guarded, "wrong disposable sign-in staging fixture");
    pool
}

#[tokio::test]
#[ignore = "exact fresh local generated ES256 and disposable PG17.12, no challenge or provider"]
async fn real_signed_identity_stages_exact_owner_then_runs_policy() {
    let Fixture {
        audience,
        jwks,
        valid,
        invalid,
        expired,
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .expect("configured reviewed local verifier");
    assert!(matches!(
        verifier.0.verify(&invalid[20]),
        Err(privy::Refusal::Invalid)
    ));
    assert!(matches!(
        verifier.0.verify(&expired),
        Err(privy::Refusal::Expired)
    ));
    let identity = verifier
        .0
        .verify(&valid[0])
        .ok()
        .expect("valid independent ES256 signature");
    assert!(identity.subject() == "did:privy:local-fixture-only");

    let actor = pool("api").await;
    let admin = pool("pilot_admin").await; // local test read/incorrect role only
    let mk = |mark| FreshSessionDraft {
        digest: [mark; 32],
        device: DEVICE.to_owned(),
    };
    assert!(matches!(
        open_identity(&admin, &identity, mk(241)).await,
        Err(SignInRefusal::Unavailable)
    ));

    let mut opened = open_identity(&actor, &identity, mk(242))
        .await
        .ok()
        .expect("exact 0017 write witness");
    assert!(opened.principal == EXPECTED);
    let scope: Option<String> =
        sqlx::query_scalar("SELECT nullif(current_setting('app.principal_id',true),'')")
            .fetch_one(&mut *opened.tx)
            .await
            .unwrap();
    assert!(scope.as_deref() == Some(EXPECTED));

    let admitted = opened
        .evaluate(AccessMode::InviteOnly, None)
        .await
        .ok()
        .expect("same real policy");
    assert_eq!(admitted.basis(), Basis::AllowRule);
    admitted.rollback().await.unwrap();
    let scope: Option<String> =
        sqlx::query_scalar("SELECT nullif(current_setting('app.principal_id',true),'')")
            .fetch_one(&actor)
            .await
            .unwrap();
    assert!(scope.is_none());
    let leaked: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users.sessions WHERE device=$1)")
            .bind(DEVICE)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(!leaked);
    actor.close().await;
    admin.close().await;
}

#[tokio::test]
#[ignore = "exact fresh local generated ES256 and disposable PG17.12"]
async fn stage_requires_receipt_after_deferred_validation() {
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let actor = pool("api").await;
    let admin = pool("pilot_admin").await;
    for (mark, fault) in [
        (246, "none"),
        (247, "delete"),
        (248, "rewrite"),
        (249, "raise"),
    ] {
        sqlx::query("SELECT set_config('app.sign_in_fixture_fault',$1,false)")
            .bind(fault)
            .execute(&actor)
            .await
            .unwrap();
        // Only this unit fixture supplies a deadline. The identity itself is a
        // genuinely verified independent signature, never an injected owner.
        let proof = VerifiedSignIn {
            identity: verifier.0.verify(&valid[0]).ok().unwrap(),
            challenge_deadline: Instant::now() + Duration::from_secs(15),
        };
        let draft = FreshSessionDraft {
            digest: [mark; 32],
            device: "fixture-stage-deferred".into(),
        };
        let result = stage_sign_in(&actor, proof, draft, AccessMode::InviteOnly, None).await;
        if fault == "none" {
            let staged = result.ok().expect("genuine account's exact stage");
            assert_eq!(staged.basis(), Basis::AllowRule);
            staged.rollback().await.unwrap();
        } else {
            assert!(
                matches!(result, Err(SignInRefusal::Unavailable)),
                "fault {fault} must never stage a receipt"
            );
        }
        let leaked: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM users.sessions WHERE device='fixture-stage-deferred')",
        )
        .fetch_one(&admin)
        .await
        .unwrap();
        assert!(!leaked);
    }
    actor.close().await;
    admin.close().await;
}

#[tokio::test]
#[ignore = "exact fresh local generated ES256 and disposable PG17.12"]
async fn exact_committed_session_is_reread_before_next_stage() {
    use super::commit_witness::commit_fixture_admission;
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let actor = pool("api").await;
    let admin = pool("pilot_admin").await;
    let new_proof = || VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(15),
    };
    let d = |mark| FreshSessionDraft {
        digest: [mark; 32],
        device: "fixture-commit-readback".into(),
    };
    let control = new_proof();
    let exact = commit_fixture_admission(&actor, &control, d(210))
        .await
        .ok()
        .unwrap();
    assert!(exact.verify(&actor).await.is_ok());
    assert!(matches!(
        exact.verify(&admin).await,
        Err(SignInRefusal::Unavailable)
    ));
    sqlx::query("SELECT set_config('app.principal_id',$1,false)")
        .bind(EXPECTED)
        .execute(&actor)
        .await
        .unwrap();
    assert!(matches!(
        exact.verify(&actor).await,
        Err(SignInRefusal::Unavailable)
    ));
    sqlx::query("RESET app.principal_id")
        .execute(&actor)
        .await
        .unwrap();
    assert!(exact.verify(&actor).await.is_ok());

    for (mark, statement) in [
        (211, "DELETE FROM users.sessions WHERE token_hash=$1"),
        (
            212,
            "UPDATE users.sessions SET created_at=created_at+delta, last_active_at=last_active_at+delta FROM (SELECT CASE WHEN mod((extract(epoch FROM created_at)*1000000)::bigint,1000)=999 THEN interval '-1 microsecond' ELSE interval '1 microsecond' END AS delta FROM users.sessions WHERE token_hash=$1) d WHERE token_hash=$1",
        ),
        (
            213,
            "UPDATE users.sessions SET last_active_at=last_active_at+interval '1 microsecond' WHERE token_hash=$1",
        ),
        (
            214,
            "UPDATE users.sessions SET revoked_at=statement_timestamp() WHERE token_hash=$1",
        ),
        (
            215,
            "UPDATE users.sessions SET token_hash=decode(repeat('90',32),'hex') WHERE token_hash=$1",
        ),
        (
            216,
            "UPDATE users.sessions SET public_id='different' WHERE token_hash=$1",
        ),
    ] {
        let proof = new_proof();
        let committed = commit_fixture_admission(&actor, &proof, d(mark))
            .await
            .ok()
            .unwrap();
        let digest = [mark; 32];
        let present: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users.sessions WHERE token_hash=$1)")
                .bind(digest.as_slice())
                .fetch_one(&admin)
                .await
                .unwrap();
        assert!(present, "row must be independently present after commit");
        assert_eq!(
            sqlx::query(statement)
                .bind(digest.as_slice())
                .execute(&admin)
                .await
                .unwrap()
                .rows_affected(),
            1
        );
        assert!(
            matches!(
                committed.verify(&actor).await,
                Err(SignInRefusal::Unavailable)
            ),
            "postcommit fault {mark}"
        );
    }
    actor.close().await;
    admin.close().await;
}

#[tokio::test]
#[ignore = "exact fresh local generated ES256, disposable PG17.12 and Redis8.0.2"]
async fn committed_session_requires_exact_readonly_redis_witness() {
    use super::commit_witness::commit_fixture_admission;
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    };
    let (mut fixture, reader, _) = redis_clients().await;
    let db = pool("api").await;
    let pg_admin = pool("pilot_admin").await;
    let committed = commit_fixture_admission(
        &db,
        &proof,
        FreshSessionDraft {
            digest: [220; 32],
            device: "fixture-redis-witness".into(),
        },
    )
    .await
    .ok()
    .unwrap();
    let (key, created, expiry) = committed.cache_expectation(90_000).unwrap();
    assert_eq!(key, format!("fixture-native:session:{}", "dc".repeat(32)));
    let exact_attempt: String =
        sqlx::query_scalar("SELECT id::text FROM users.sessions WHERE token_hash=$1")
            .bind([220u8; 32].as_slice())
            .fetch_one(&pg_admin)
            .await
            .unwrap();
    let seeder = fixture.clone();
    let seed = |who: &'static str, seen, expire| {
        let key = key.clone();
        let mut f = seeder.clone();
        let attempt = exact_attempt.clone();
        async move {
            let _: i64 = redis::cmd("DEL")
                .arg(&key)
                .query_async(&mut f)
                .await
                .unwrap();
            let _: i64 = redis::cmd("HSET")
                .arg(&key)
                .arg("principal")
                .arg(who)
                .arg("created_ms")
                .arg(created)
                .arg("seen_ms")
                .arg(seen)
                .arg("attempt")
                .arg(attempt)
                .query_async(&mut f)
                .await
                .unwrap();
            let expire_set: bool = redis::cmd("PEXPIREAT")
                .arg(&key)
                .arg(expire)
                .query_async(&mut f)
                .await
                .unwrap();
            assert!(expire_set);
        }
    };
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    seed(EXPECTED, created, expiry).await;
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_ok());
    let _: i64 = redis::cmd("HSET")
        .arg(&key)
        .arg("attempt")
        .arg("different")
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    seed(EXPECTED, created, expiry).await;
    let fence = committed.fence_key();
    let _: () = redis::cmd("SET")
        .arg(&fence)
        .arg("fixture-fenced")
        .arg("PXAT")
        .arg(expiry)
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    let _: i64 = redis::cmd("DEL")
        .arg(fence)
        .query_async(&mut fixture)
        .await
        .unwrap();
    for (who, seen, ends) in [
        ("00000000-0000-4000-8000-000000000002", created, expiry),
        (EXPECTED, created + 1, expiry),
        (EXPECTED, created, expiry + 1),
        (EXPECTED, created, expiry - 1),
    ] {
        seed(who, seen, ends).await;
        assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    }
    for flag in ["revoked", "pending"] {
        seed(EXPECTED, created, expiry).await;
        let _: i64 = redis::cmd("HSET")
            .arg(&key)
            .arg(flag)
            .arg("0")
            .query_async(&mut fixture)
            .await
            .unwrap();
        assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    }
    seed(EXPECTED, created, expiry).await;
    let _: bool = redis::cmd("PERSIST")
        .arg(&key)
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    seed(EXPECTED, created, expiry).await;
    let mut reader_conn = reader.get_multiplexed_async_connection().await.unwrap();
    let write: redis::RedisResult<i64> = redis::cmd("HSET")
        .arg(&key)
        .arg("pending")
        .arg("1")
        .query_async(&mut reader_conn)
        .await;
    assert!(write.is_err());
    let outside: redis::RedisResult<i64> = redis::cmd("PEXPIRETIME")
        .arg("fixture-native:nonce")
        .query_async(&mut reader_conn)
        .await;
    assert!(outside.is_err());
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-pexpiretime")
        .query_async(&mut fixture)
        .await
        .unwrap();
    let pong: String = redis::cmd("PING")
        .query_async(&mut reader_conn)
        .await
        .unwrap();
    assert_eq!(pong, "PONG");
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+pexpiretime")
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_ok());

    // A rejected PostgreSQL receipt must not open a Redis connection.
    let before: String = redis::cmd("INFO")
        .arg("stats")
        .query_async(&mut fixture)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users.sessions WHERE token_hash=$1")
        .bind([220_u8; 32].as_slice())
        .execute(&pg_admin)
        .await
        .unwrap();
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_err());
    let after: String = redis::cmd("INFO")
        .arg("stats")
        .query_async(&mut fixture)
        .await
        .unwrap();
    fn accepted(s: &str) -> u64 {
        s.lines()
            .find_map(|line| line.strip_prefix("total_connections_received:"))
            .unwrap()
            .parse()
            .unwrap()
    }
    assert_eq!(accepted(&before), accepted(&after));
    db.close().await;
    pg_admin.close().await;
}

async fn redis_clients() -> (
    redis::aio::MultiplexedConnection,
    redis::Client,
    redis::Client,
) {
    let port = std::env::var("INVICTUS_REDIS_WITNESS_PORT")
        .unwrap()
        .parse::<u16>()
        .unwrap();
    let nonce = std::env::var("INVICTUS_REDIS_WITNESS_NONCE").unwrap();
    let reader_nonce = std::env::var("INVICTUS_REDIS_READER_NONCE").unwrap();
    assert!(port > 1024 && nonce.len() == 32 && reader_nonce.len() == 32);
    assert!(
        nonce
            .bytes()
            .chain(reader_nonce.bytes())
            .all(|b| b.is_ascii_hexdigit())
    );
    let admin =
        redis::Client::open(format!("redis://default:{nonce}@127.0.0.1:{port}/15")).unwrap();
    let reader = redis::Client::open(format!(
        "redis://fixture_reader:{reader_nonce}@127.0.0.1:{port}/15"
    ))
    .unwrap();
    let writer_nonce = std::env::var("INVICTUS_REDIS_WRITER_NONCE").unwrap();
    assert!(writer_nonce.len() == 32 && writer_nonce.bytes().all(|b| b.is_ascii_hexdigit()));
    let writer = redis::Client::open(format!(
        "redis://fixture_writer:{writer_nonce}@127.0.0.1:{port}/15"
    ))
    .unwrap();
    let mut fixture = admin.get_multiplexed_async_connection().await.unwrap();
    let seen: String = redis::cmd("GET")
        .arg("fixture-native:nonce")
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert_eq!(seen, nonce);
    let info: String = redis::cmd("INFO")
        .arg("server")
        .query_async(&mut fixture)
        .await
        .unwrap();
    assert!(info.lines().any(|x| x == "redis_version:8.0.2"));
    (fixture, reader, writer)
}

#[tokio::test]
#[ignore = "exact local ES256, isolated PostgreSQL 17.12 and Redis 8.0.2"]
async fn publication_never_exposes_partial_or_overwrites_existing_session() {
    use super::commit_witness::commit_fixture_admission;
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let make_proof = || VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    };
    let draft = |mark| FreshSessionDraft {
        digest: [mark; 32],
        device: "fixture-staged-publisher".into(),
    };
    let (mut redis, reader, writer) = redis_clients().await;
    let db = pool("api").await;
    let proof = make_proof();
    let committed = commit_fixture_admission(&db, &proof, draft(230))
        .await
        .ok()
        .unwrap();
    let (live, _, expiry) = committed.cache_expectation(90_000).unwrap();
    let stage = committed.stage_key();
    assert!(!stage.starts_with("fixture-native:session:"));

    for rule in ["eval", "hset", "pexpireat", "renamenx"] {
        let _: () = redis::cmd("ACL")
            .arg("SETUSER")
            .arg("fixture_writer")
            .arg(format!("-{rule}"))
            .query_async(&mut redis)
            .await
            .unwrap();
        assert!(
            committed.publish_cache(&writer, 90_000).await.is_err(),
            "ACL {rule}"
        );
        let existing: i64 = redis::cmd("EXISTS")
            .arg(&live)
            .arg(&stage)
            .query_async(&mut redis)
            .await
            .unwrap();
        assert_eq!(existing, 0, "ACL {rule} must not publish or create a stage");
        let _: () = redis::cmd("ACL")
            .arg("SETUSER")
            .arg("fixture_writer")
            .arg(format!("+{rule}"))
            .query_async(&mut redis)
            .await
            .unwrap();
    }
    // In a distinct staging namespace, a pre-existing key is not ours to alter.
    let _: () = redis::cmd("SET")
        .arg(&stage)
        .arg("other")
        .arg("PX")
        .arg(60_000)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        committed
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await
            .is_err()
    );
    let held: String = redis::cmd("GET")
        .arg(&stage)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(held, "other");
    let _: i64 = redis::cmd("DEL")
        .arg(&stage)
        .query_async(&mut redis)
        .await
        .unwrap();

    let _: i64 = redis::cmd("HSET")
        .arg(&live)
        .arg("revoked")
        .arg("1")
        .query_async(&mut redis)
        .await
        .unwrap();
    let _: bool = redis::cmd("PEXPIREAT")
        .arg(&live)
        .arg(expiry - 15_000)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        committed
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await
            .is_err()
    );
    let fields: Vec<String> = redis::cmd("HGETALL")
        .arg(&live)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(fields, ["revoked", "1"]);
    let until: i64 = redis::cmd("PEXPIRETIME")
        .arg(&live)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(until, expiry - 15_000);
    let _: i64 = redis::cmd("DEL")
        .arg(&live)
        .query_async(&mut redis)
        .await
        .unwrap();

    assert!(
        committed
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await
            .is_ok()
    );
    let exists: i64 = redis::cmd("EXISTS")
        .arg(&stage)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(exists, 0);
    let until: i64 = redis::cmd("PEXPIRETIME")
        .arg(&live)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(until, expiry);
    assert!(
        committed
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await
            .is_err()
    );
    assert!(committed.confirm_cache(&db, &reader, 90_000).await.is_ok());

    let proof = make_proof();
    let another = commit_fixture_admission(&db, &proof, draft(231))
        .await
        .ok()
        .unwrap();
    let (other_live, _, other_expiry) = another.cache_expectation(90_000).unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(
        another
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await,
        Err(super::commit_witness::PublicationRefusal::Aborted {
            phase: super::commit_witness::AbortPhase::ConfirmationRejected,
            sql_revoked: true,
            cache: None,
        })
    );
    assert!(another.verify(&db).await.is_err());
    assert!(committed.verify(&db).await.is_ok());
    // On read failure, an exact expiring record may exist, but no success
    // escapes the boundary. This test intentionally does not claim cleanup.
    let until: i64 = redis::cmd("PEXPIRETIME")
        .arg(&other_live)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(until, other_expiry);
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    db.close().await;
}

#[tokio::test]
#[ignore = "exact local ES256, isolated PostgreSQL 17.12 and Redis 8.0.2"]
async fn acknowledged_write_with_failed_read_refuses_unverified_cleanup() {
    use super::commit_witness::{PublicationRefusal, commit_fixture_admission};
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    };
    let db = pool("api").await;
    let admin = pool("pilot_admin").await;
    let (mut redis, reader, writer) = redis_clients().await;
    let issue = |mark| {
        commit_fixture_admission(
            &db,
            &proof,
            FreshSessionDraft {
                digest: [mark; 32],
                device: "fixture-cleanup-check".into(),
            },
        )
    };
    let committed = issue(233).await.ok().unwrap();
    assert!(committed.revoke_exact_sql(&admin).await.is_err());
    assert!(committed.verify(&db).await.is_ok());
    let exact = committed.revoke_exact_sql(&db).await.ok().unwrap();
    assert_eq!(committed.revoke_exact_sql(&db).await.ok(), Some(exact));
    assert!(committed.verify(&db).await.is_err());

    let overwritten = issue(234).await.ok().unwrap();
    let _: sqlx::postgres::PgQueryResult = sqlx::query(
        "UPDATE users.sessions SET token_hash=decode(repeat('91',32),'hex') WHERE token_hash=$1",
    )
    .bind([234_u8; 32].as_slice())
    .execute(&admin)
    .await
    .unwrap();
    assert!(overwritten.revoke_exact_sql(&db).await.is_err());
    let untouched: bool=sqlx::query_scalar(
        "SELECT revoked_at IS NULL FROM users.sessions WHERE token_hash=decode(repeat('91',32),'hex')")
        .fetch_one(&admin).await.unwrap();
    assert!(untouched);

    let blocked = issue(235).await.ok().unwrap();
    sqlx::query("SELECT set_config('app.fixture_suppress_revoke','on',false)")
        .execute(&db)
        .await
        .unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(
        blocked
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await,
        Err(PublicationRefusal::Aborted {
            phase: super::commit_witness::AbortPhase::ConfirmationRejected,
            sql_revoked: false,
            cache: None,
        })
    );
    assert!(blocked.verify(&db).await.is_ok()); // no claim that SQL was revoked
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    sqlx::query("RESET app.fixture_suppress_revoke")
        .execute(&db)
        .await
        .unwrap();
    assert!(blocked.revoke_exact_sql(&db).await.is_ok());
    db.close().await;
}

#[tokio::test]
#[ignore = "exact local ES256, isolated PostgreSQL 17.12 and Redis 8.0.2"]
async fn ordered_fence_stops_late_redis_publication_and_revokes_owned_rows() {
    use super::commit_witness::{CacheCancellation, PublicationRefusal, commit_fixture_admission};
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    };
    let db = pool("api").await;
    let (mut redis, reader, writer) = redis_clients().await;
    let issue = |mark| {
        commit_fixture_admission(
            &db,
            &proof,
            FreshSessionDraft {
                digest: [mark; 32],
                device: "fixture-fence".into(),
            },
        )
    };
    let late = issue(237).await.ok().unwrap();
    let (late_key, _, late_expiry) = late.cache_expectation(90_000).unwrap();
    assert!(late.observe_cancelled_cache(&reader, 90_000).await.is_err());
    assert!(late.revoke_exact_sql(&db).await.is_ok());
    assert_eq!(
        late.cancel_exact_cache(&writer, &reader, 90_000).await,
        Ok(CacheCancellation::FencedAbsent)
    );
    // Run the exact Redis publisher that had already cleared PG preflight
    // before cancellation. Fresh PG refusal cannot mask a fence failure.
    assert_eq!(
        late.publish_cache(&writer, 90_000).await,
        Err(PublicationRefusal::Rejected)
    );
    let count: i64 = redis::cmd("EXISTS")
        .arg(&late_key)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(
        late.cancel_exact_cache(&writer, &reader, 90_000).await,
        Ok(CacheCancellation::FencedAbsent)
    );
    let until: i64 = redis::cmd("PEXPIRETIME")
        .arg(late.fence_key())
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(until, late_expiry);

    let published = issue(238).await.ok().unwrap();
    let (live, created, expiry) = published.cache_expectation(90_000).unwrap();
    assert!(published.publish_cache(&writer, 90_000).await.is_ok());
    let _: i64 = redis::cmd("HSET")
        .arg(&live)
        .arg("seen_ms")
        .arg(created + 1)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(published.revoke_exact_sql(&db).await.is_ok());
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("-hset")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        published
            .cancel_exact_cache(&writer, &reader, 90_000)
            .await
            .is_err()
    );
    let status: Option<String> = redis::cmd("HGET")
        .arg(&live)
        .arg("revoked")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(status, None);
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("+hset")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(
        published.cancel_exact_cache(&writer, &reader, 90_000).await,
        Ok(CacheCancellation::FencedRevoked)
    );
    assert_eq!(
        published.cancel_exact_cache(&writer, &reader, 90_000).await,
        Ok(CacheCancellation::FencedRevoked)
    );
    let state: (String, i64) = redis::pipe()
        .cmd("HGET")
        .arg(&live)
        .arg("revoked")
        .cmd("PEXPIRETIME")
        .arg(&live)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(state, ("1".into(), expiry));
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        published
            .cancel_exact_cache(&writer, &reader, 90_000)
            .await
            .is_err()
    );
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(
        published.observe_cancelled_cache(&reader, 90_000).await,
        Ok(CacheCancellation::FencedRevoked)
    );

    let foreign = issue(239).await.ok().unwrap();
    let (other, _, other_expiry) = foreign.cache_expectation(90_000).unwrap();
    let _: () = redis::cmd("SET")
        .arg(foreign.fence_key())
        .arg("unrelated")
        .arg("PXAT")
        .arg(other_expiry)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        foreign
            .cancel_exact_cache(&writer, &reader, 90_000)
            .await
            .is_err()
    );
    assert_eq!(
        foreign.publish_cache(&writer, 90_000).await,
        Err(PublicationRefusal::Rejected)
    );
    let marker: String = redis::cmd("GET")
        .arg(foreign.fence_key())
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(marker, "unrelated");
    let _: i64 = redis::cmd("DEL")
        .arg(foreign.fence_key())
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(foreign.publish_cache(&writer, 90_000).await.is_ok());
    let _: i64 = redis::cmd("HSET")
        .arg(&other)
        .arg("attempt")
        .arg("other-attempt")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert!(
        foreign
            .cancel_exact_cache(&writer, &reader, 90_000)
            .await
            .is_err()
    );
    let flags: (String, Option<String>) = redis::cmd("HMGET")
        .arg(&other)
        .arg("attempt")
        .arg("revoked")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(flags, ("other-attempt".into(), None));
    db.close().await;
}

#[tokio::test]
#[ignore = "exact local ES256, isolated PostgreSQL 17.12 and Redis 8.0.2"]
async fn exact_cleanup_records_sql_and_cache_independently() {
    use super::commit_witness::{
        AbortPhase, CacheCancellation, PublicationRefusal, commit_fixture_admission,
    };
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    };
    let db = pool("api").await;
    let (mut redis, reader, writer) = redis_clients().await;
    let issue = |mark| {
        commit_fixture_admission(
            &db,
            &proof,
            FreshSessionDraft {
                digest: [mark; 32],
                device: "fixture-coordinated-close".into(),
            },
        )
    };
    for (mark, suppress_sql) in [(201, false), (202, true)] {
        let attempt = issue(mark).await.ok().unwrap();
        let (key, created, expiry) = attempt.cache_expectation(90_000).unwrap();
        attempt.publish_cache(&writer, 90_000).await.unwrap();
        let _: i64 = redis::cmd("HSET")
            .arg(&key)
            .arg("seen_ms")
            .arg(created + 1)
            .query_async(&mut redis)
            .await
            .unwrap();
        if suppress_sql {
            sqlx::query("SELECT set_config('app.fixture_suppress_revoke','on',false)")
                .execute(&db)
                .await
                .unwrap();
        }
        assert_eq!(
            attempt
                .finish_published(&db, &writer, &reader, 90_000)
                .await,
            Err(PublicationRefusal::Aborted {
                phase: AbortPhase::ConfirmationRejected,
                sql_revoked: !suppress_sql,
                cache: Some(CacheCancellation::FencedRevoked),
            })
        );
        let witnessed: (String, i64) = redis::pipe()
            .cmd("HGET")
            .arg(&key)
            .arg("revoked")
            .cmd("PEXPIRETIME")
            .arg(&key)
            .query_async(&mut redis)
            .await
            .unwrap();
        assert_eq!(witnessed, ("1".into(), expiry));
        assert_eq!(attempt.verify(&db).await.is_ok(), suppress_sql);
        sqlx::query("RESET app.fixture_suppress_revoke")
            .execute(&db)
            .await
            .unwrap();
    }
    let attempt = issue(203).await.ok().unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("-eval")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(
        attempt
            .publish_and_confirm(&db, &writer, &reader, 90_000)
            .await,
        Err(PublicationRefusal::Aborted {
            phase: AbortPhase::WriterUnconfirmed,
            sql_revoked: true,
            cache: None,
        })
    );
    assert!(attempt.verify(&db).await.is_err());
    assert!(
        attempt
            .observe_cancelled_cache(&reader, 90_000)
            .await
            .is_err()
    );
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("+eval")
        .query_async(&mut redis)
        .await
        .unwrap();
    db.close().await;
}

#[cfg(feature = "public-v1")]
#[tokio::test]
#[ignore = "in-process Axum, locally signed specimen, disposable PostgreSQL17.12 and Redis8.0.2"]
async fn held_http_failure_sends_no_cookie_or_account_binding() {
    use super::commit_witness::commit_fixture_admission;
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, StatusCode, header},
        response::IntoResponse,
        routing::post,
    };
    use std::sync::Arc;
    use tower::ServiceExt;

    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = Arc::new(VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    });
    let db = pool("api").await;
    let (mut redis, reader, writer) = redis_clients().await;
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    // This router exists only inside this test. It has no client-controlled
    // issuer proof and no path that serializes a positive account DTO.
    let app=Router::new().route("/v1/session",post({
        let db=db.clone();
        move || {
            let (db, reader, writer, proof)=(db.clone(), reader.clone(), writer.clone(),Arc::clone(&proof));
            async move {
                let session=commit_fixture_admission(&db,&proof,FreshSessionDraft{
                    digest:[204;32],device:"fixture-http-refusal".into(),
                }).await.ok().unwrap();
                assert!(session.publish_and_confirm(&db,&writer,&reader,90_000).await.is_err());
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [(header::CACHE_CONTROL,"no-store"),(header::CONTENT_TYPE,"application/problem+json")],
                    r#"{"type":"about:blank","title":"Session temporarily unavailable","status":503,"code":"unavailable"}"#,
                ).into_response()
            }
        }
    }));
    let answer = app
        .oneshot(Request::post("/v1/session").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(answer.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!answer.headers().contains_key(header::SET_COOKIE));
    assert!(!answer.headers().contains_key("invictus-account-binding"));
    let bytes = to_bytes(answer.into_body(), 1024).await.unwrap();
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(value["status"], 503);
    assert_eq!(value["code"], "unavailable");
    assert!(!String::from_utf8_lossy(&bytes).contains(EXPECTED));
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    db.close().await;
}

#[tokio::test]
#[ignore = "disposable PostgreSQL account schema and independently generated local identity"]
async fn account_projection_reads_owner_and_exact_consent_roster() {
    use super::commit_witness::commit_fixture_admission;
    use serde_json::{Value, json};
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(15),
    };
    let api = pool("api").await;
    let admin = pool("pilot_admin").await;
    let session = commit_fixture_admission(
        &api,
        &proof,
        FreshSessionDraft {
            digest: [207; 32],
            device: "fixture-account-projection".into(),
        },
    )
    .await
    .ok()
    .unwrap();
    let read = session.account_payload(&api).await.unwrap();
    assert_eq!(read["id"], "a1111111");
    assert_eq!(read["username"], "fixture_owner");
    assert_eq!(read["createdAt"], 1_685_577_600i64);
    assert!(read["asOf"].as_i64().unwrap() > 1_685_577_600i64);
    assert_eq!(read["picture"], Value::Null);
    assert_eq!(read["mfa"], Value::Null);
    assert_eq!(
        read["identities"],
        json!([
            {"method":"google","label":"","linkedAt":1704067200},
            {"method":"wallet","label":"local-linked-subject","linkedAt":1704153600}
        ])
    );
    let svm = bs58::encode([0x23; 32]).into_string();
    let evm = format!("0x{}", "ab".repeat(20));
    assert_eq!(
        read["wallets"],
        json!([
            {"id":format!("solana:{svm}"),"family":"solana","address":svm,
             "kind":"embedded","name":"Source label","privyWalletId":"opaque-imported"},
            {"id":format!("evm:{evm}"),"family":"evm","address":evm,
             "kind":"linked","name":"0xabab…abab","privyWalletId":null}
        ])
    );
    let display = read["consents"].as_array().unwrap();
    assert_eq!(display.len(), 20);
    assert!(display.iter().all(|r| r["version"] != "z-accepted"));
    assert_eq!(
        read["requiredConsents"],
        json!([{"kind":"terms","version":"revoked","url":"/terms"}])
    );
    #[cfg(feature = "public-v1")]
    export_account_wire("rich", &read).await;
    assert!(matches!(
        session.account_payload(&admin).await,
        Err(SignInRefusal::Unavailable)
    ));

    let original: String = sqlx::query_scalar(
        "DELETE FROM system.settings WHERE key='api.account' RETURNING value::text",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(matches!(
        session.account_payload(&api).await,
        Err(SignInRefusal::Unavailable)
    ));
    for (value, valid) in [
        (
            json!({"open":false,"consents":[{"kind":"terms","version":"v1","url":"/\\outside"}]}),
            false,
        ),
        (json!({"open":false,"consents":null}), false),
        (json!({"open":false,"consents":[]}), true),
    ] {
        sqlx::query(
            "INSERT INTO system.settings(key,value) VALUES ('api.account',$1::text::jsonb)
                     ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
        )
        .bind(value.to_string())
        .execute(&admin)
        .await
        .unwrap();
        let outcome = session.account_payload(&api).await;
        if valid {
            let empty_required = outcome.unwrap();
            assert_eq!(empty_required["requiredConsents"], json!([]));
            #[cfg(feature = "public-v1")]
            export_account_wire("empty-required", &empty_required).await;
        } else {
            assert!(matches!(outcome, Err(SignInRefusal::Unavailable)));
        }
    }
    sqlx::query("UPDATE system.settings SET value=$1::text::jsonb WHERE key='api.account'")
        .bind(original)
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE users.sessions SET revoked_at=now() WHERE device='fixture-account-projection'",
    )
    .execute(&admin)
    .await
    .unwrap();
    assert!(matches!(
        session.account_payload(&api).await,
        Err(SignInRefusal::Unavailable)
    ));
}

#[cfg(feature = "public-v1")]
async fn export_account_wire(name: &str, account: &serde_json::Value) {
    use axum::{
        Json,
        body::to_bytes,
        http::{StatusCode, header},
        response::IntoResponse,
    };
    use std::io::Write;
    // Separate browser-side process checks the actual bytes from Axum. No
    // session controller, authentication cookie, or route is asserted here.
    let Some(directory) = std::env::var_os("INVICTUS_ACCOUNT_WIRE_OUTPUT") else {
        return;
    };
    let response = (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(account),
    )
        .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let path = std::path::PathBuf::from(directory).join(format!("{name}.json"));
    std::fs::File::create_new(path)
        .unwrap()
        .write_all(&bytes)
        .unwrap();
}

#[cfg(feature = "public-v1")]
#[tokio::test]
#[ignore = "in-process Axum locally signed fixture and isolated PG + Redis; never use external-auth tokens"]
async fn held_http_success_and_missing_account_gate_use_the_exact_local_session() {
    exercise_held_http_session(false).await;
}

#[cfg(feature = "public-v1")]
#[tokio::test]
#[ignore = "in-process Axum locally signed fixture, isolated PG + Redis and actual Positions rows"]
async fn held_http_issued_session_reads_nonempty_owned_positions() {
    exercise_held_http_session(true).await;
}

#[cfg(feature = "public-v1")]
async fn exercise_held_http_session(with_positions: bool) {
    use super::commit_witness::http::{
        LocalCookie, delete_session, get_account, get_positions, respond,
    };
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{HeaderMap, Request, StatusCode, Uri, header},
        routing::{delete, get, post},
    };
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use serde_json::Value;
    use sha2::{Digest, Sha256};
    use std::{io::Write, sync::Arc};
    use tower::ServiceExt;
    use zeroize::Zeroizing;

    let file = std::env::var_os("INVICTUS_LOCAL_COOKIE_ENTROPY").unwrap();
    let bytes = Zeroizing::new(std::fs::read(file).unwrap());
    assert_eq!(bytes.len(), 96);
    let good = Arc::new(LocalCookie::from_fixture_random(
        bytes[..32].try_into().unwrap(),
    ));
    let another = Arc::new(LocalCookie::from_fixture_random(
        bytes[32..64].try_into().unwrap(),
    ));
    let denied = Arc::new(LocalCookie::from_fixture_random(
        bytes[64..].try_into().unwrap(),
    ));
    let Fixture {
        audience,
        jwks,
        valid,
        ..
    } = fixture();
    let verifier = TrustedPrivyVerifier::install(ConfirmedPrivyKeys {
        jwks: serde_json::to_vec(&jwks).unwrap(),
        audience,
        obtained_at: Instant::now(),
    })
    .ok()
    .unwrap();
    let proof = Arc::new(VerifiedSignIn {
        identity: verifier.0.verify(&valid[0]).ok().unwrap(),
        challenge_deadline: Instant::now() + Duration::from_secs(30),
    });
    let db = pool("api").await;
    let admin = pool("pilot_admin").await;
    let (mut redis, reader, writer) = redis_clients().await;
    let hex = |bytes: &[u8]| -> String {
        use std::fmt::Write;
        bytes
            .iter()
            .fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
                write!(out, "{byte:02x}").unwrap();
                out
            })
    };
    let router = |cookie: Arc<LocalCookie>| {
        let (db, reader, writer, proof) = (
            db.clone(),
            reader.clone(),
            writer.clone(),
            Arc::clone(&proof),
        );
        let once = Arc::new(std::sync::Mutex::new(Some(proof)));
        Router::new().route(
            "/v1/session",
            post(move |headers: HeaderMap| {
                let (db, reader, writer, proof, cookie) = (
                    db.clone(),
                    reader.clone(),
                    writer.clone(),
                    once.lock().unwrap().take(),
                    Arc::clone(&cookie),
                );
                async move {
                    match proof {
                        Some(proof) => {
                            respond(&db, &writer, &reader, &proof, &headers, &cookie).await
                        }
                        None => super::commit_witness::http::fixture_already_consumed(),
                    }
                }
            }),
        )
    };
    let req = || Request::post("/v1/session");
    let app = router(good);
    let success = app
        .clone()
        .oneshot(req().body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(success.status(), StatusCode::CREATED);
    assert_eq!(success.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(success.headers()[header::CONTENT_TYPE], "application/json");
    assert_eq!(
        success
            .headers()
            .get_all("invictus-account-binding")
            .iter()
            .count(),
        1
    );
    let issued_binding = success.headers()["invictus-account-binding"].clone();
    assert_eq!(issued_binding.as_bytes().len(), 64);
    assert_eq!(
        success.headers().get_all(header::SET_COOKIE).iter().count(),
        1
    );
    assert!(success.headers()[header::SET_COOKIE].is_sensitive());
    let cookie = success.headers()[header::SET_COOKIE].to_str().unwrap();
    let (pair, flags) = cookie.split_once("; ").unwrap();
    let opaque = pair.strip_prefix("__Host-invictus_session=").unwrap();
    assert_eq!(opaque.len(), 43);
    assert_eq!(
        Zeroizing::new(URL_SAFE_NO_PAD.decode(opaque).unwrap()).as_slice(),
        &bytes[..32]
    );
    let max = flags
        .strip_prefix("Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=")
        .unwrap()
        .parse::<i64>()
        .unwrap();
    let digest = Sha256::digest(opaque.as_bytes());
    let key = format!("fixture-native:session:{}", hex(&digest));
    let cookie_for_return = Zeroizing::new(pair.to_string());
    let owner:(String,i64)=sqlx::query_as(
        "SELECT principal_id::text,(extract(epoch FROM created_at)*1000)::bigint FROM users.sessions
         WHERE token_hash=$1 AND revoked_at IS NULL",
    ).bind(digest.as_slice()).fetch_one(&admin).await.unwrap();
    assert_eq!(owner.0, EXPECTED);
    let (cache_owner, cache_created, cache_expiry): (String, i64, i64) = redis::pipe()
        .cmd("HGET")
        .arg(&key)
        .arg("principal")
        .cmd("HGET")
        .arg(&key)
        .arg("created_ms")
        .cmd("PEXPIRETIME")
        .arg(&key)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(cache_owner, EXPECTED);
    assert!((owner.1 - cache_created).abs() <= 1);
    assert_eq!(cache_expiry, cache_created + 90_000);
    assert!((1..=90).contains(&max));
    let body = to_bytes(success.into_body(), 64 * 1024).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&body).unwrap()["id"],
        "a1111111"
    );
    if let Some(directory) = std::env::var_os("INVICTUS_ACCOUNT_WIRE_OUTPUT") {
        let path = std::path::PathBuf::from(directory).join("local-created.json");
        File::create_new(path).unwrap().write_all(&body).unwrap();
    }

    let private_app = Router::new().route(
        "/v1/me",
        get({
            let (db, reader) = (db.clone(), reader.clone());
            move |headers: HeaderMap| {
                let (db, reader) = (db.clone(), reader.clone());
                async move { get_account(&db, &reader, &headers).await }
            }
        }),
    );
    let private_app = if with_positions {
        private_app.route(
            "/v1/me/positions",
            get({
                let (db, reader) = (db.clone(), reader.clone());
                move |headers: HeaderMap, uri: Uri| {
                    let (db, reader) = (db.clone(), reader.clone());
                    async move { get_positions(&db, &reader, &headers, &uri).await }
                }
            }),
        )
    } else {
        private_app
    };
    let request_get = || Request::get("/v1/me").header(header::COOKIE, cookie_for_return.as_str());
    let positions_req =
        |path: &str| Request::get(path).header(header::COOKIE, cookie_for_return.as_str());
    let path = "/v1/me/positions";
    let read_positions = || {
        private_app.clone().oneshot(
            positions_req(path)
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
    };
    let no_private_payload = |response: axum::response::Response, expected: StatusCode| async move {
        assert_eq!(response.status(), expected);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert!(!response.headers().contains_key(header::SET_COOKIE));
        assert!(!response.headers().contains_key("invictus-account-binding"));
        let body = to_bytes(response.into_body(), 2048).await.unwrap();
        let problem: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(problem["status"], expected.as_u16());
        assert!(problem.get("positions").is_none());
    };

    let absent = private_app
        .clone()
        .oneshot(request_get().body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(absent.status(), StatusCode::PRECONDITION_REQUIRED);
    let wrong = private_app
        .clone()
        .oneshot(
            request_get()
                .header("invictus-expected-account", "0".repeat(64))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);
    let dup = private_app
        .clone()
        .oneshot(
            request_get()
                .header(header::COOKIE, cookie_for_return.as_str())
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup.status(), StatusCode::UNAUTHORIZED);
    let mut probe = redis.clone();
    let _: i64 = redis::cmd("HSET")
        .arg(&key)
        .arg("principal")
        .arg("00000000-0000-4000-8000-000000000002")
        .query_async(&mut probe)
        .await
        .unwrap();
    let wrong_owner = private_app
        .clone()
        .oneshot(
            request_get()
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let _: i64 = redis::cmd("HSET")
        .arg(&key)
        .arg("principal")
        .arg(EXPECTED)
        .query_async(&mut probe)
        .await
        .unwrap();
    assert_eq!(wrong_owner.status(), StatusCode::UNAUTHORIZED);

    let attempt: String =
        sqlx::query_scalar("SELECT id::text FROM users.sessions WHERE token_hash=$1")
            .bind(digest.as_slice())
            .fetch_one(&admin)
            .await
            .unwrap();
    let stamp_before:i64=sqlx::query_scalar("SELECT (extract(epoch FROM last_active_at)*1000000)::bigint FROM users.sessions WHERE token_hash=$1")
        .bind(digest.as_slice()).fetch_one(&admin).await.unwrap();
    let seen_before: i64 = redis::cmd("HGET")
        .arg(&key)
        .arg("seen_ms")
        .query_async(&mut redis)
        .await
        .unwrap();
    let fence = format!("fixture-native:session-cancel:{attempt}");
    let _: () = redis::cmd("SET")
        .arg(&fence)
        .arg("fixture-force-fence")
        .arg("PXAT")
        .arg(cache_expiry)
        .query_async(&mut redis)
        .await
        .unwrap();
    let fenced = private_app
        .clone()
        .oneshot(
            request_get()
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let _: i64 = redis::cmd("DEL")
        .arg(&fence)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(fenced.status(), StatusCode::UNAUTHORIZED);

    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("-eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    let offline = private_app
        .clone()
        .oneshot(
            request_get()
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_reader")
        .arg("+eval_ro")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(offline.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(!offline.headers().contains_key(header::SET_COOKIE));
    let valid = private_app
        .clone()
        .oneshot(
            request_get()
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(valid.status(), StatusCode::OK);
    assert_eq!(valid.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!valid.headers().contains_key(header::SET_COOKIE));
    let get_body = to_bytes(valid.into_body(), 64 * 1024).await.unwrap();
    let post: Value = serde_json::from_slice(&body).unwrap();
    let read: Value = serde_json::from_slice(&get_body).unwrap();
    assert_eq!(read["id"], post["id"]);
    assert_eq!(read["wallets"], post["wallets"]);
    assert_eq!(read["consents"], post["consents"]);
    if let Some(directory) = std::env::var_os("INVICTUS_ACCOUNT_WIRE_OUTPUT") {
        let path = std::path::PathBuf::from(directory).join("local-resumed.json");
        File::create_new(path)
            .unwrap()
            .write_all(&get_body)
            .unwrap();
    }

    if with_positions {
        for (request, expected) in [
            (Request::get(path), StatusCode::UNAUTHORIZED),
            (positions_req(path), StatusCode::PRECONDITION_REQUIRED),
            (
                positions_req(path).header("invictus-expected-account", "0".repeat(64)),
                StatusCode::UNAUTHORIZED,
            ),
            (
                positions_req(path)
                    .header("invictus-expected-account", &issued_binding)
                    .header("invictus-expected-account", &issued_binding),
                StatusCode::PRECONDITION_REQUIRED,
            ),
            (
                positions_req("/v1/me/positions?limit=1")
                    .header("invictus-expected-account", &issued_binding),
                StatusCode::BAD_REQUEST,
            ),
        ] {
            let response = private_app
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            no_private_payload(response, expected).await;
        }

        let missing = sqlx::query("UPDATE asset.tokens SET symbol=NULL WHERE token_id=1")
            .execute(&admin)
            .await
            .unwrap();
        assert_eq!(missing.rows_affected(), 1);
        no_private_payload(
            read_positions().await.unwrap(),
            StatusCode::SERVICE_UNAVAILABLE,
        )
        .await;
        sqlx::query("UPDATE asset.tokens SET symbol='FixtureBase' WHERE token_id=1")
            .execute(&admin)
            .await
            .unwrap();

        // The exact attempt fence is not read by initial cache lookup. This
        // refusal therefore checks the post-projection witness on a real GET.
        let _: () = redis::cmd("SET")
            .arg(&fence)
            .arg(&attempt)
            .arg("PXAT")
            .arg(cache_expiry)
            .query_async(&mut redis)
            .await
            .unwrap();
        no_private_payload(read_positions().await.unwrap(), StatusCode::UNAUTHORIZED).await;
        let _: i64 = redis::cmd("DEL")
            .arg(&fence)
            .query_async(&mut redis)
            .await
            .unwrap();

        // Reader permissions remain separate from writer/admin.
        let _: () = redis::cmd("ACL")
            .arg("SETUSER")
            .arg("fixture_reader")
            .arg("-eval_ro")
            .query_async(&mut redis)
            .await
            .unwrap();
        no_private_payload(
            read_positions().await.unwrap(),
            StatusCode::SERVICE_UNAVAILABLE,
        )
        .await;
        let _: () = redis::cmd("ACL")
            .arg("SETUSER")
            .arg("fixture_reader")
            .arg("+eval_ro")
            .query_async(&mut redis)
            .await
            .unwrap();

        let response = read_positions().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        assert!(!response.headers().contains_key(header::SET_COOKIE));
        assert!(!response.headers().contains_key("invictus-account-binding"));
        let body = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
        let page: Value = serde_json::from_slice(&body).unwrap();
        let rows = page["positions"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["wallet"], "Fixture Positions A");
        assert_eq!(
            rows[0]["amounts"]["base"],
            "9007199254740993000000000000000001"
        );
        assert_eq!(rows[0]["amounts"]["quote"], "0");
        assert_eq!(rows[0]["valueUsd"]["status"], "unavailable");
        assert_eq!(page["nextCursor"], Value::Null);
        let directory = std::env::var_os("INVICTUS_POSITIONS_WIRE_OUTPUT")
            .expect("isolated Positions byte witness output");
        File::create_new(std::path::PathBuf::from(directory).join("owned-positions.json"))
            .unwrap()
            .write_all(&body)
            .unwrap();
    }

    let stamp_after:i64=sqlx::query_scalar("SELECT (extract(epoch FROM last_active_at)*1000000)::bigint FROM users.sessions WHERE token_hash=$1")
        .bind(digest.as_slice()).fetch_one(&admin).await.unwrap();
    let seen_after: i64 = redis::cmd("HGET")
        .arg(&key)
        .arg("seen_ms")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!((stamp_after, seen_after), (stamp_before, seen_before));
    let logout = Router::new().route(
        "/v1/session",
        delete({
            let (db, reader, writer) = (db.clone(), reader.clone(), writer.clone());
            move |headers: HeaderMap| {
                let (db, reader, writer) = (db.clone(), reader.clone(), writer.clone());
                async move { delete_session(&db, &writer, &reader, &headers).await }
            }
        }),
    );
    let delete_req =
        || Request::delete("/v1/session").header(header::COOKIE, cookie_for_return.as_str());
    let trusted = "https://invictus-fixture.invalid";
    for (origin, expected, status) in [
        (
            "https://different.invalid",
            issued_binding.to_str().unwrap(),
            StatusCode::FORBIDDEN,
        ),
        (trusted, &"0".repeat(64), StatusCode::UNAUTHORIZED),
    ] {
        let r = logout
            .clone()
            .oneshot(
                delete_req()
                    .header(header::ORIGIN, origin)
                    .header("invictus-expected-account", expected)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r.status(), status);
        assert!(!r.headers().contains_key(header::SET_COOKIE));
    }
    let read_revoked = || {
        sqlx::query_scalar::<_, Option<i64>>(
        "SELECT (extract(epoch FROM revoked_at)*1000000)::bigint FROM users.sessions WHERE token_hash=$1",
    ).bind(digest.as_slice()).fetch_one(&admin)
    };
    assert_eq!(read_revoked().await.unwrap(), None);
    let logout_req = || {
        delete_req()
            .header(header::ORIGIN, trusted)
            .header("invictus-expected-account", &issued_binding)
            .body(Body::empty())
            .unwrap()
    };
    let _: () = redis::cmd("SET")
        .arg(&fence)
        .arg(&attempt)
        .arg("PXAT")
        .arg(cache_expiry)
        .query_async(&mut redis)
        .await
        .unwrap();
    let fenced_logout = logout.clone().oneshot(logout_req()).await.unwrap();
    assert_eq!(fenced_logout.status(), StatusCode::UNAUTHORIZED);
    assert!(!fenced_logout.headers().contains_key(header::SET_COOKIE));
    assert_eq!(read_revoked().await.unwrap(), None);
    let _: i64 = redis::cmd("DEL")
        .arg(&fence)
        .query_async(&mut redis)
        .await
        .unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("-eval")
        .query_async(&mut redis)
        .await
        .unwrap();
    let failure = logout.clone().oneshot(logout_req()).await.unwrap();
    let _: () = redis::cmd("ACL")
        .arg("SETUSER")
        .arg("fixture_writer")
        .arg("+eval")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(failure.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(!failure.headers().contains_key(header::SET_COOKIE));
    let revoked_stamp = read_revoked()
        .await
        .unwrap()
        .expect("SQL durable despite Redis outage");
    let cache_alive: i64 = redis::cmd("PEXPIRETIME")
        .arg(&key)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(cache_alive, cache_expiry);
    if with_positions {
        // Independent SQL revocation already committed even though the cache
        // writer was denied and its surviving cache key still looks active.
        no_private_payload(read_positions().await.unwrap(), StatusCode::UNAUTHORIZED).await;
    }
    let refused = private_app
        .oneshot(
            request_get()
                .header("invictus-expected-account", &issued_binding)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(refused.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!refused.headers().contains_key("invictus-account-binding"));
    assert!(!refused.headers().contains_key(header::SET_COOKIE));
    let refusal = to_bytes(refused.into_body(), 2048).await.unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&refusal).unwrap()["status"],
        401
    );
    assert!(!String::from_utf8_lossy(&refusal).contains("a1111111"));
    for _ in 0..2 {
        let done = logout.clone().oneshot(logout_req()).await.unwrap();
        assert_eq!(done.status(), StatusCode::NO_CONTENT);
        assert_eq!(done.headers().get_all(header::SET_COOKIE).iter().count(), 1);
        assert_eq!(
            done.headers()[header::SET_COOKIE],
            "__Host-invictus_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"
        );
        assert_eq!(read_revoked().await.unwrap(), Some(revoked_stamp));
        assert!(to_bytes(done.into_body(), 1).await.unwrap().is_empty());
    }
    let marker: String = redis::cmd("GET")
        .arg(&fence)
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(marker, attempt);
    let tombstone: String = redis::cmd("HGET")
        .arg(&key)
        .arg("revoked")
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(tombstone, "1");
    let reuse = app
        .oneshot(req().body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(reuse.status(), StatusCode::CONFLICT);
    assert!(!reuse.headers().contains_key(header::SET_COOKIE));
    let rejected = router(another)
        .oneshot(
            req()
                .header(header::COOKIE, "theme=day")
                .header(header::COOKIE, cookie_for_return.as_str())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::CONFLICT);
    assert!(!rejected.headers().contains_key(header::SET_COOKIE));
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM users.sessions WHERE device='fixture-native-cookie-201'",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(count, 1);

    let before: String = sqlx::query_scalar(
        "DELETE FROM system.settings WHERE key='api.account' RETURNING value::text",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    let no_account = router(denied)
        .oneshot(req().body(Body::empty()).unwrap())
        .await
        .unwrap();
    sqlx::query("INSERT INTO system.settings(key,value) VALUES ('api.account',$1::text::jsonb)")
        .bind(before)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(no_account.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(no_account.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!no_account.headers().contains_key(header::SET_COOKIE));
    assert!(
        !no_account
            .headers()
            .contains_key("invictus-account-binding")
    );
    let denied_text = Zeroizing::new(URL_SAFE_NO_PAD.encode(&bytes[64..]));
    let denied_digest = Sha256::digest(denied_text.as_bytes());
    let revoked: bool =
        sqlx::query_scalar("SELECT revoked_at IS NOT NULL FROM users.sessions WHERE token_hash=$1")
            .bind(denied_digest.as_slice())
            .fetch_one(&admin)
            .await
            .unwrap();
    assert!(revoked);
    let denied_keys: i64 = redis::cmd("EXISTS")
        .arg(format!("fixture-native:session:{}", hex(&denied_digest)))
        .query_async(&mut redis)
        .await
        .unwrap();
    assert_eq!(denied_keys, 0);
}
