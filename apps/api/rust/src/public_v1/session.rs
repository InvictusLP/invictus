//! Whose session a cookie is. `users.sessions` is the only record of it, so one that ends is refused by every process
//! from the moment that commits. (TypeScript asks a copy in Redis, which a session ended here would not reach: the two
//! never serve accounts side by side.)
use serde::Deserialize;
use sqlx::PgPool;

use super::{ReadError, account::Caller, settings::Gate, write::Write};

pub(super) enum Session {
    Live(Caller),
    /// Revoked, past its idle or absolute limit, or of an account that may hold none.
    Ended,
    Unknown,
}

const FIND: &str = "
SELECT principal_id::text, live, touch_due FROM users.find_session(decode($1::text, 'hex'), $2::bigint, $3::bigint)";
/// Of several requests that find it due, one writes.
const TOUCH: &str = "
UPDATE users.sessions SET last_active_at = now()
WHERE token_hash = decode($1::text, 'hex') AND revoked_at IS NULL AND last_active_at <= now() - interval '1 minute'";
/// The rules of a sign-in: not active, under a suspension no one has lifted, or tied to a sanctioned address.
pub(super) const REFUSED: &str = "
SELECT (
  EXISTS (SELECT 1 FROM users.principals WHERE id = $1::text::uuid AND status <> 'active')
  OR EXISTS (SELECT 1 FROM compliance.suspensions
    WHERE principal_id = $1::text::uuid AND decision IS DISTINCT FROM 'lifted')
  OR EXISTS (
    SELECT 1 FROM wallet.wallets w JOIN compliance.sanctioned_addresses s ON s.vm = w.vm AND s.address = w.address
    WHERE w.principal_id = $1::text::uuid AND w.removed_at IS NULL)
) AS refused";
const END_ALL: &str = "
UPDATE users.sessions SET revoked_at = now() WHERE principal_id = $1::text::uuid AND revoked_at IS NULL";

#[derive(Deserialize)]
pub(super) struct Verdict {
    pub(super) refused: bool,
}

/// `token_hash` is the hex SHA-256 of the cookie's value.
pub(super) async fn find(
    pool: &PgPool,
    gate: &Gate,
    token_hash: String,
) -> Result<Session, ReadError> {
    // One statement by a unique index: every request of an account pays for it.
    let find = sqlx::query_as(FIND)
        .bind(&token_hash)
        .bind(gate.session_idle_ms)
        .bind(gate.session_absolute_ms)
        .fetch_optional(pool);
    // Boxed for the reason `begin` is.
    let found: Option<(String, bool, bool)> = Box::pin(find).await?;
    let Some((principal, is_live, is_due)) = found else {
        return Ok(Session::Unknown);
    };
    if !is_live {
        return Ok(Session::Ended);
    }
    let caller = Caller {
        principal,
        token_hash,
        telegram_subject: None,
    };
    if is_due && !touch(pool, &caller).await? {
        return Ok(Session::Ended);
    }
    Ok(Session::Live(caller))
}

/// Counts the idle limit from now, at most once a minute, and then also asks whether the account may still hold a
/// session. One that may not loses all of them, and this answer with it.
async fn touch(pool: &PgPool, caller: &Caller) -> Result<bool, ReadError> {
    let mut write = Write::begin(pool, caller.clone(), None).await?;
    if write
        .run(TOUCH, vec![caller.token_hash.as_str().into()])
        .await?
        == 0
    {
        return Ok(true);
    }
    let params = || vec![caller.principal.as_str().into()];
    let verdict: Option<Verdict> = write.first(REFUSED, params()).await?;
    let is_refused = verdict.ok_or(ReadError::Unavailable)?.refused;
    if is_refused {
        write.run(END_ALL, params()).await?;
    }
    write.commit().await?;
    Ok(!is_refused)
}
