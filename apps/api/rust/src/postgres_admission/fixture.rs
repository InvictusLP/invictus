use super::*;
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{net::Ipv4Addr, time::Duration};

const A: &str = "did:privy:local-fixture-only";
const B: &str = "did:privy:admission-prior";
const C: &str = "did:privy:admission-suspended";
const D: &str = "did:privy:admission-redeem";
const E: &str = "did:privy:admission-sanctioned";
const DB: &str = "invictus_auth_owner_witness_fixture";

async fn pool() -> PgPool {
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
                .username("api")
                .ssl_mode(PgSslMode::Disable),
        )
        .await
        .unwrap();
    let guarded: bool = sqlx::query_scalar(
        "SELECT session_user='api' AND current_user='api' AND current_database()=$1
             AND host(inet_server_addr())='127.0.0.1' AND inet_server_port()=$2
             AND current_setting('server_version_num')='170012'
             AND current_setting('invictus.admission_fixture',true)='native-admission-sqlx-v1'",
    )
    .bind(DB)
    .bind(i32::from(port))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(guarded, "wrong disposable admission fixture");
    pool
}

async fn staged(pool: &PgPool, subject: &'static str, mark: u8) -> VerifiedOpenedSession {
    let mut tx = pool.begin().await.unwrap();
    sqlx::raw_sql(
        "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ WRITE;
        SET LOCAL search_path=pg_catalog,pg_temp;
        SET LOCAL statement_timeout='1000ms'; SET LOCAL lock_timeout='400ms';",
    )
    .execute(&mut *tx)
    .await
    .unwrap();
    // Only this ignored, guarded fixture invokes the genuine 0017 definer with
    // a fixed synthetic identity and a noncredential record marker.
    let (principal, session): (String, String) = sqlx::query_as(
        "SELECT principal_id::text,session_id::text FROM users.open_session($1,$2,$3,NULL)",
    )
    .bind(subject)
    .bind([mark; 32].as_slice())
    .bind("native-admission-sqlx-fixture")
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    VerifiedOpenedSession {
        tx,
        principal,
        session,
    }
}

#[tokio::test]
#[ignore = "requires exact disposable PG17.12 native admission/RLS and seeded migration slices"]
async fn actual_policy_and_owner_transaction() {
    let pool = pool().await;
    let mut mismatched = staged(&pool, A, 220).await;
    mismatched.session = "00000000-0000-4000-8000-000000000002".to_owned();
    assert!(matches!(
        mismatched.evaluate(AccessMode::Open, None).await,
        Err(Refusal::StorageUnavailable)
    ));

    // Review actual keyset pages independently through the same adapter.
    let mut a = SqlxAdmission::from_verified_open(staged(&pool, A, 220).await)
        .await
        .ok()
        .unwrap();
    let p1 = a.screen_wallets(WalletPageRequest::First).await.unwrap();
    assert_eq!(p1.count, 200);
    assert!(p1.has_allow_rule && !p1.has_ban_rule);
    let p2 = a
        .screen_wallets(WalletPageRequest::After(p1.last.unwrap()))
        .await
        .unwrap();
    assert_eq!(p2.count, 200);
    assert!(!p2.has_allow_rule && !p2.has_ban_rule);
    let p3 = a
        .screen_wallets(WalletPageRequest::After(p2.last.unwrap()))
        .await
        .unwrap();
    assert_eq!(p3.count, 1);
    assert!(p3.has_ban_rule && !p3.has_sanctioned_address);
    assert!(matches!(
        a.evaluate(AccessMode::Open, None).await,
        Err(Refusal::AccountUnavailable)
    ));
    for (subject, mark) in [(C, 221), (E, 222)] {
        let code = InviteDigest::from_sha256([225; 32]);
        assert!(matches!(
            staged(&pool, subject, mark)
                .await
                .evaluate(AccessMode::Open, Some(&code))
                .await,
            Err(Refusal::AccountUnavailable)
        ));
    }

    let prior = staged(&pool, B, 223)
        .await
        .evaluate(AccessMode::InviteOnly, None)
        .await
        .ok()
        .unwrap();
    assert_eq!(prior.basis(), Basis::PriorInvitation);
    prior.rollback().await.unwrap();

    for bytes in [226, 227, 228] {
        // expired, revoked, missing
        let code = InviteDigest::from_sha256([bytes; 32]);
        assert!(matches!(
            staged(&pool, D, 224)
                .await
                .evaluate(AccessMode::InviteOnly, Some(&code))
                .await,
            Err(Refusal::InvitationRequired)
        ));
    }
    let code = InviteDigest::from_sha256([225; 32]);
    let rolled_back = staged(&pool, D, 224)
        .await
        .evaluate(AccessMode::InviteOnly, Some(&code))
        .await
        .ok()
        .unwrap();
    assert_eq!(rolled_back.basis(), Basis::InvitationRedeemed);
    rolled_back.rollback().await.unwrap();

    let admitted = staged(&pool, D, 224)
        .await
        .evaluate(AccessMode::InviteOnly, Some(&code))
        .await
        .ok()
        .unwrap();
    assert_eq!(admitted.basis(), Basis::InvitationRedeemed);
    // Commit only in this guarded test. No exposed production commit bypass.
    admitted.scope.tx.commit().await.unwrap();
    let reentry = staged(&pool, D, 229)
        .await
        .evaluate(AccessMode::InviteOnly, Some(&code))
        .await
        .ok()
        .unwrap();
    assert_eq!(reentry.basis(), Basis::PriorInvitation);
    reentry.rollback().await.unwrap();
    let foreign = staged(&pool, "did:privy:admission-other", 230).await;
    assert!(matches!(
        foreign.evaluate(AccessMode::InviteOnly, Some(&code)).await,
        Err(Refusal::InvitationRequired)
    ));

    let residual: Option<String> =
        sqlx::query_scalar("SELECT nullif(current_setting('app.principal_id',true),'')")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(residual.is_none());
    pool.close().await;
}
