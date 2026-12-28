//! Test-only session read. Uses owner-scoped PostgreSQL RLS;
//! cache hints are never accepted as database authority.
use super::*;
use std::fmt::Write;

pub(super) const ISSUED_BINDING: &str = "invictus-account-binding";
const EXPECTED_BINDING: &str = "invictus-expected-account";

pub(super) fn binding(digest: &[u8; 32], principal: &str) -> String {
    // Correlation only. A binding never authenticates without the cookie and
    // exact independent Redis + PostgreSQL scope checks.
    let mut hash = Sha256::new();
    hash.update(b"invictus-account-scope/v1\0");
    hash.update(digest);
    hash.update(principal.as_bytes());
    hex(&hash.finalize())
}

pub(super) fn hex(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(text, "{byte:02x}").expect("String writes are infallible");
    }
    text
}

pub(super) fn inbound_digest(headers: &HeaderMap) -> Option<[u8; 32]> {
    let mut token = None;
    for line in headers.get_all(header::COOKIE).iter() {
        for part in line.to_str().ok()?.split(';') {
            let Some((key, val)) = part.trim().split_once('=') else {
                continue;
            };
            if key != NAME {
                continue;
            }
            if token.is_some() || val.len() != 43 {
                return None;
            }
            let raw = Zeroizing::new(URL_SAFE_NO_PAD.decode(val).ok()?);
            if raw.len() != 32
                || Zeroizing::new(URL_SAFE_NO_PAD.encode(raw.as_slice())).as_str() != val
            {
                return None;
            }
            token = Some(Sha256::digest(val.as_bytes()).into());
        }
    }
    token
}

pub(super) fn expected(headers: &HeaderMap) -> Option<&str> {
    let mut entries = headers.get_all(EXPECTED_BINDING).iter();
    let only = entries.next()?.to_str().ok()?;
    (entries.next().is_none()
        && only.len() == 64
        && only
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
    .then_some(only)
}

pub(super) type Witness = (String, String, i64, i64, i64);
const CACHE_READ: &str = "
local v=redis.call('HMGET',KEYS[1],'principal','attempt','created_ms','seen_ms','revoked','pending')
if not v[1] or not v[2] or not v[3] or not v[4] or (v[5] and (ARGV[3]~='1' or v[5]~='1')) or v[6] then return nil end
if #KEYS==2 and (ARGV[2]~=v[2] or redis.call('EXISTS',KEYS[2])~=0) then return nil end
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local start=tonumber(v[3])
local seen=tonumber(v[4])
local expiry=redis.call('PEXPIRETIME',KEYS[1])
if not start or not seen or start>now or seen<start or seen>now
    or expiry<=now or expiry-start~=tonumber(ARGV[1]) then return nil end
return {v[1],v[2],start,expiry,seen,expiry-now}";

pub(super) async fn cached(
    reader: &redis::Client,
    key: &str,
    exact: Option<&str>,
    allow_revoked: bool,
) -> Result<Option<(Witness, Instant)>, SignInRefusal> {
    type Reply = (String, String, i64, i64, i64, i64);
    let started = Instant::now();
    let raw: Option<Reply> = tokio::time::timeout(REDIS_BUDGET, async {
        let mut conn = reader.get_multiplexed_async_connection().await?;
        let mut cmd = redis::cmd("EVAL_RO");
        cmd.arg(CACHE_READ)
            .arg(if exact.is_some() { 2 } else { 1 })
            .arg(key);
        if let Some(attempt) = exact {
            cmd.arg(format!("fixture-native:session-cancel:{attempt}"));
        }
        cmd.arg(HORIZON_MS)
            .arg(exact.unwrap_or(""))
            .arg(u8::from(allow_revoked))
            .query_async(&mut conn)
            .await
    })
    .await
    .map_err(|_| SignInRefusal::Unavailable)?
    .map_err(|_: redis::RedisError| SignInRefusal::Unavailable)?;
    let Some((principal, attempt, created, expires, seen, left)) = raw else {
        return Ok(None);
    };
    if !(1..=HORIZON_MS).contains(&left) {
        return Ok(None);
    }
    let deadline = started
        .checked_add(Duration::from_millis(
            u64::try_from(left).map_err(|_| SignInRefusal::Unavailable)?,
        ))
        .ok_or(SignInRefusal::Unavailable)?;
    Ok(Some((
        (principal, attempt, created, expires, seen),
        deadline,
    )))
}

pub(super) struct BoundRead {
    pub(super) tx: Transaction<'static, Postgres>,
    key: String,
    digest: [u8; 32],
    cache: Witness,
}

pub(super) enum ReadRefusal {
    Unauthorized,
    BindingRequired,
    Unavailable,
}

impl ReadRefusal {
    pub(super) fn response(self) -> Response {
        match self {
            Self::Unauthorized => problem(StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::BindingRequired => problem(
                StatusCode::PRECONDITION_REQUIRED,
                "account_binding_required",
            ),
            Self::Unavailable => unavailable(),
        }
    }
}

impl BoundRead {
    pub(super) async fn begin(
        pool: &PgPool,
        reader: &redis::Client,
        headers: &HeaderMap,
    ) -> Result<Self, ReadRefusal> {
        let digest = inbound_digest(headers).ok_or(ReadRefusal::Unauthorized)?;
        let expected = expected(headers).ok_or(ReadRefusal::BindingRequired)?;
        let key = format!("{REDIS_SCOPE}{}", hex(&digest));
        let (cache, _) = cached(reader, &key, None, false)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?
            .ok_or(ReadRefusal::Unauthorized)?;
        let mut tx = owner_transaction(pool, &cache.0, true)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?;
        if !matches_session(&mut tx, &digest, &cache)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?
            || binding(&digest, &cache.0) != expected
        {
            return Err(ReadRefusal::Unauthorized);
        }
        Ok(Self {
            tx,
            key,
            digest,
            cache,
        })
    }

    pub(super) fn principal(&self) -> &str {
        &self.cache.0
    }

    pub(super) async fn finish(
        self,
        pool: &PgPool,
        reader: &redis::Client,
    ) -> Result<(), ReadRefusal> {
        let Self {
            tx,
            key,
            digest,
            cache,
        } = self;
        tx.commit().await.map_err(|_| ReadRefusal::Unavailable)?;
        let (observed, deadline) = cached(reader, &key, Some(&cache.1), false)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?
            .ok_or(ReadRefusal::Unauthorized)?;
        if observed != cache {
            return Err(ReadRefusal::Unauthorized);
        }
        let mut after = owner_transaction(pool, &cache.0, true)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?;
        if !matches_session(&mut after, &digest, &cache)
            .await
            .map_err(|_| ReadRefusal::Unavailable)?
        {
            return Err(ReadRefusal::Unauthorized);
        }
        after.commit().await.map_err(|_| ReadRefusal::Unavailable)?;
        if Instant::now() >= deadline {
            return Err(ReadRefusal::Unauthorized);
        }
        Ok(())
    }
}

pub(in crate::postgres_admission::sign_in) async fn get_account(
    pool: &PgPool,
    reader: &redis::Client,
    headers: &HeaderMap,
) -> Response {
    let mut scope = match BoundRead::begin(pool, reader, headers).await {
        Ok(scope) => scope,
        Err(refusal) => return refusal.response(),
    };
    let principal = scope.principal().to_owned();
    let Ok(value) = account::read_scoped(&mut scope.tx, &principal).await else {
        return unavailable();
    };
    if let Err(refusal) = scope.finish(pool, reader).await {
        return refusal.response();
    }
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(value),
    )
        .into_response()
}

pub(super) async fn owner_transaction(
    pool: &PgPool,
    principal: &str,
    read_only: bool,
) -> Result<Transaction<'static, Postgres>, SignInRefusal> {
    let mut tx = pool.begin().await.map_err(db_unavailable)?;
    sqlx::query(if read_only {
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
    } else {
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED READ WRITE"
    })
    .execute(&mut *tx)
    .await
    .map_err(db_unavailable)?;
    sqlx::raw_sql(
        "SET LOCAL search_path=pg_catalog,pg_temp; SET LOCAL statement_timeout='1000ms';
        SET LOCAL lock_timeout='400ms'; SET LOCAL idle_in_transaction_session_timeout='2500ms'",
    )
    .execute(&mut *tx)
    .await
    .map_err(db_unavailable)?;
    let guard:bool=sqlx::query_scalar(
        "SELECT current_user='api' AND session_user='api'
        AND nullif(current_setting('app.principal_id',true),'') IS NULL
        AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls))
        AND (SELECT count(*)=2 AND bool_and(relrowsecurity AND relforcerowsecurity AND row_security_active(oid))
          FROM pg_class WHERE oid IN ('users.sessions'::regclass,'users.principals'::regclass))")
        .fetch_one(&mut *tx).await.map_err(db_unavailable)?;
    if !guard {
        return Err(SignInRefusal::Unavailable);
    }
    sqlx::query("SELECT set_config('app.principal_id',$1,true)")
        .bind(principal)
        .execute(&mut *tx)
        .await
        .map_err(db_unavailable)?;
    Ok(tx)
}

async fn matches_session(
    tx: &mut Transaction<'static, Postgres>,
    digest: &[u8; 32],
    cache: &Witness,
) -> Result<bool, SignInRefusal> {
    let exact: bool = sqlx::query_scalar(
        "SELECT nullif(current_setting('app.principal_id',true),'')=$1 AND EXISTS (
          SELECT 1 FROM users.sessions s JOIN users.principals p ON p.id=s.principal_id
          WHERE s.id=$2::text::uuid AND p.id=$1::text::uuid AND s.token_hash=$3
            AND s.revoked_at IS NULL AND p.status='active'
            AND floor(extract(epoch FROM s.created_at)*1000)=$4::bigint::numeric
            AND s.created_at<=transaction_timestamp())
        ",
    )
    .bind(&cache.0)
    .bind(&cache.1)
    .bind(digest.as_slice())
    .bind(cache.2)
    .fetch_one(&mut **tx)
    .await
    .map_err(db_unavailable)?;
    Ok(exact)
}
