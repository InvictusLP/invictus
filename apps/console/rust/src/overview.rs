use super::{SessionHeaders, SessionLimits, SessionUnavailable, touch_on};
use serde::Serialize;
use tokio_postgres::{Client, IsolationLevel};

const QUERY: &str = include_str!("read-overview.sql");
const MAX_EXACT_JSON_INTEGER: i64 = (1 << 53) - 1;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    as_of: String,
    open_suspensions: i64,
    unchecked_hooks: i64,
    active_invitations: i64,
    active_bans: i64,
    active_banners: i64,
}

pub async fn read_overview(
    client: &mut Client,
    headers: &SessionHeaders,
    limits: &SessionLimits,
) -> Result<Option<Overview>, SessionUnavailable> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(|_| SessionUnavailable)?;
    // Hidden rows could fabricate zero counts. Fail closed instead; prove role grants before any mount.
    tx.batch_execute("SET LOCAL statement_timeout = '1000ms'; SET LOCAL row_security = off")
        .await
        .map_err(|_| SessionUnavailable)?;
    if touch_on(&tx, headers, limits).await?.is_none() {
        tx.rollback().await.map_err(|_| SessionUnavailable)?;
        return Ok(None);
    }
    let result = counts(&tx).await?;
    tx.commit().await.map_err(|_| SessionUnavailable)?;
    Ok(Some(result))
}

pub(crate) async fn counts(
    tx: &tokio_postgres::Transaction<'_>,
) -> Result<Overview, SessionUnavailable> {
    let row = tx
        .query_one(QUERY, &[])
        .await
        .map_err(|_| SessionUnavailable)?;
    let count = |name| {
        let n: i64 = row.try_get(name).map_err(|_| SessionUnavailable)?;
        (0..=MAX_EXACT_JSON_INTEGER)
            .contains(&n)
            .then_some(n)
            .ok_or(SessionUnavailable)
    };
    let as_of: String = row.try_get("as_of").map_err(|_| SessionUnavailable)?;
    if as_of.len() != 24 {
        return Err(SessionUnavailable);
    }
    let result = Overview {
        as_of,
        open_suspensions: count("open_suspensions")?,
        unchecked_hooks: count("unchecked_hooks")?,
        active_invitations: count("active_invitations")?,
        active_bans: count("active_bans")?,
        active_banners: count("active_banners")?,
    };
    Ok(result)
}
