//! Isolated verification of durable storage. No Redis/client/cookie capability is constructed here.
use super::*;

pub(super) struct CommittedSession<'a> {
    proof: &'a VerifiedSignIn,
    principal: String,
    session: String,
    digest: [u8; 32],
    created_us: i64,
    public_id: String,
}

pub(super) async fn commit_fixture_admission<'a>(
    pool: &PgPool,
    proof: &'a VerifiedSignIn,
    draft: FreshSessionDraft,
) -> Result<CommittedSession<'a>, SignInRefusal> {
    let digest = draft.digest;
    let (mut admitted, principal, session) =
        stage_verified(pool, proof, draft, AccessMode::InviteOnly, None).await?;
    let (created_us, public_id): (i64, String) = sqlx::query_as(
        "SELECT (extract(epoch FROM s.created_at)*1000000)::bigint, s.public_id
         FROM users.sessions s
         WHERE s.id=$1::text::uuid AND s.principal_id=$2::text::uuid AND s.token_hash=$3
           AND s.created_at=transaction_timestamp() AND s.last_active_at=s.created_at
           AND s.revoked_at IS NULL",
    )
    .bind(&session)
    .bind(&principal)
    .bind(digest.as_slice())
    .fetch_one(&mut *admitted.scope.tx)
    .await
    .map_err(db_unavailable)?;
    proof.check_fresh()?;
    admitted.scope.tx.commit().await.map_err(db_unavailable)?;
    Ok(CommittedSession {
        proof,
        principal,
        session,
        digest,
        created_us,
        public_id,
    })
}

impl CommittedSession<'_> {
    async fn scoped_receipt_tx(
        &self,
        pool: &PgPool,
        read_only: bool,
    ) -> Result<Transaction<'static, Postgres>, SignInRefusal> {
        let mut tx = pool.begin().await.map_err(db_unavailable)?;
        let isolation = if read_only {
            "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
        } else {
            "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ WRITE"
        };
        sqlx::query(isolation)
            .execute(&mut *tx)
            .await
            .map_err(db_unavailable)?;
        sqlx::raw_sql(
            "SET LOCAL search_path=pg_catalog,pg_temp;
             SET LOCAL statement_timeout='1000ms'; SET LOCAL lock_timeout='400ms';
             SET LOCAL idle_in_transaction_session_timeout='2500ms';",
        )
        .execute(&mut *tx)
        .await
        .map_err(db_unavailable)?;
        let safe: Option<bool> = sqlx::query_scalar(
            "SELECT current_user='api' AND session_user='api'
                 AND NOT r.rolsuper AND NOT r.rolbypassrls
                 AND (current_setting('transaction_read_only')='on')=$1
                 AND current_setting('transaction_isolation')=CASE WHEN $1 THEN 'repeatable read' ELSE 'serializable' END
                 AND nullif(current_setting('app.principal_id',true),'') IS NULL
                 AND (SELECT count(*)=2 AND bool_and(relrowsecurity AND relforcerowsecurity
                                                    AND row_security_active(oid))
                      FROM pg_class WHERE oid IN ('users.principals'::regclass,'users.sessions'::regclass))
             FROM pg_roles r WHERE r.rolname=current_user",
        ).bind(read_only).fetch_optional(&mut *tx).await.map_err(db_unavailable)?;
        if safe != Some(true) {
            return Err(SignInRefusal::Unavailable);
        }
        sqlx::query("SELECT set_config('app.principal_id',$1,true)")
            .bind(&self.principal)
            .execute(&mut *tx)
            .await
            .map_err(db_unavailable)?;
        Ok(tx)
    }

    pub(super) async fn verify(&self, pool: &PgPool) -> Result<(), SignInRefusal> {
        self.proof.check_fresh()?;
        let mut tx = self.scoped_receipt_tx(pool, true).await?;
        self.require_exact_session(&mut tx).await?;
        tx.commit().await.map_err(db_unavailable)?;
        self.proof.check_fresh()
    }

    async fn require_exact_session(
        &self,
        tx: &mut Transaction<'static, Postgres>,
    ) -> Result<(), SignInRefusal> {
        let exact: bool = sqlx::query_scalar(
            "SELECT EXISTS (
               SELECT 1 FROM users.sessions s JOIN users.principals p ON p.id=s.principal_id
               WHERE p.id=$1::text::uuid AND s.id=$2::text::uuid AND s.token_hash=$3
                 AND p.privy_user_id=$4 AND p.status='active' AND s.revoked_at IS NULL
                 AND isfinite(s.created_at) AND isfinite(s.last_active_at)
                 AND s.created_at<=statement_timestamp() AND s.last_active_at=s.created_at
                 AND extract(epoch FROM s.created_at)*1000000=$5::bigint::numeric
                 AND s.public_id=$6)",
        )
        .bind(&self.principal)
        .bind(&self.session)
        .bind(self.digest.as_slice())
        .bind(self.proof.identity.subject())
        .bind(self.created_us)
        .bind(&self.public_id)
        .fetch_one(&mut **tx)
        .await
        .map_err(db_unavailable)?;
        if !exact {
            return Err(SignInRefusal::Unavailable);
        }
        Ok(())
    }
}

const REDIS_SCOPE: &str = "fixture-native:session:";
const REDIS_BUDGET: std::time::Duration = std::time::Duration::from_millis(500);

const REDIS_FRESH_WITNESS: &str = "
local v = redis.call('HMGET', KEYS[1], 'principal', 'created_ms', 'seen_ms', 'revoked', 'pending', 'attempt')
if v[1] ~= ARGV[1] or v[2] ~= ARGV[2] or v[3] ~= ARGV[2] or v[4] or v[5] or v[6] ~= ARGV[4] or redis.call('EXISTS', KEYS[2]) ~= 0 then
  return 0
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local expiry = redis.call('PEXPIRETIME', KEYS[1])
if now < tonumber(ARGV[2]) or expiry <= now or expiry ~= tonumber(ARGV[3]) then
  return 0
end
return expiry - now";

impl CommittedSession<'_> {
    pub(super) fn cache_expectation(
        &self,
        absolute_ms: i64,
    ) -> Result<(String, i64, i64), SignInRefusal> {
        use std::fmt::Write;
        let created_ms = self.created_us.div_euclid(1000);
        let expiry_ms = created_ms
            .checked_add(absolute_ms)
            .ok_or(SignInRefusal::Unavailable)?;
        if absolute_ms <= 0 || created_ms <= 0 || expiry_ms > 9_007_199_254_740_991 {
            return Err(SignInRefusal::Unavailable);
        }
        let mut key = String::with_capacity(REDIS_SCOPE.len() + 64);
        key.push_str(REDIS_SCOPE);
        for byte in self.digest {
            write!(key, "{byte:02x}").map_err(|_| SignInRefusal::Unavailable)?;
        }
        Ok((key, created_ms, expiry_ms))
    }

    // This is a final read boundary only: it cannot publish or return a cookie.
    // PostgreSQL is independently reread before even opening the Redis link.
    pub(super) async fn confirm_cache(
        &self,
        pool: &PgPool,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<(), SignInRefusal> {
        self.cache_deadline(pool, reader, absolute_ms)
            .await
            .map(|_| ())
    }

    async fn cache_deadline(
        &self,
        pool: &PgPool,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<Instant, SignInRefusal> {
        self.verify(pool).await?;
        let (key, created, expiry) = self.cache_expectation(absolute_ms)?;
        let started = Instant::now();
        let remaining_ms: i64 = tokio::time::timeout(REDIS_BUDGET, async {
            let mut conn = reader.get_multiplexed_async_connection().await?;
            redis::cmd("EVAL_RO")
                .arg(REDIS_FRESH_WITNESS)
                .arg(2)
                .arg(key)
                .arg(self.fence_key())
                .arg(&self.principal)
                .arg(created)
                .arg(expiry)
                .arg(&self.session)
                .query_async(&mut conn)
                .await
        })
        .await
        .map_err(|_| SignInRefusal::Unavailable)?
        .map_err(|_: redis::RedisError| SignInRefusal::Unavailable)?;
        if !(1..=absolute_ms).contains(&remaining_ms) {
            return Err(SignInRefusal::Unavailable);
        }
        let deadline = started
            .checked_add(std::time::Duration::from_millis(
                u64::try_from(remaining_ms).map_err(|_| SignInRefusal::Unavailable)?,
            ))
            .ok_or(SignInRefusal::Unavailable)?;
        self.verify(pool).await?;
        if Instant::now() >= deadline {
            return Err(SignInRefusal::Unavailable);
        }
        Ok(deadline)
    }
}

mod publish;
pub(super) use publish::{AbortPhase, PublicationRefusal};

mod compensation;

mod cancellation;

pub(super) use cancellation::CacheCancellation;

pub(super) mod account;

#[cfg(feature = "public-v1")]
pub(super) mod http;
