use super::{Role, SessionHeaders, SessionLimits, SessionUnavailable, touch_on};
use serde::Serialize;
use tokio_postgres::{Client, IsolationLevel};

const LIST: &str = include_str!("list-maintainers.sql");
const MAX_MAINTAINERS: usize = 1000;
const MAX_EXACT_JS_NUMBER: i64 = (1_i64 << 53) - 1;

#[derive(Serialize)]
pub struct Maintainerships {
    items: Vec<Entry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    name: String,
    login: String,
    role: Role,
    passkeys: i64,
    sessions: i64,
    removed_at: Option<String>,
}

/// For a caller that already proved the Console ingress and peer rate policy. Not a mounted route.
/// Admit and touch the opaque Console session before reading any roster, in one transaction.
pub async fn list_maintainers(
    client: &mut Client,
    headers: &SessionHeaders,
    limits: &SessionLimits,
) -> Result<Option<Maintainerships>, SessionUnavailable> {
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(|_| SessionUnavailable)?;
    tx.batch_execute("SET LOCAL statement_timeout = '1000ms'")
        .await
        .map_err(|_| SessionUnavailable)?;
    if touch_on(&tx, headers, limits).await?.is_none() {
        tx.rollback().await.map_err(|_| SessionUnavailable)?;
        return Ok(None);
    }

    let rows = tx.query(LIST, &[]).await.map_err(|_| SessionUnavailable)?;
    if rows.is_empty() || rows.len() > MAX_MAINTAINERS {
        return Err(SessionUnavailable);
    }
    let items = rows
        .into_iter()
        .map(|row| {
            let text = |column| {
                row.try_get::<_, String>(column)
                    .map_err(|_| SessionUnavailable)
            };
            let count = |column| {
                let value: i64 = row.try_get(column).map_err(|_| SessionUnavailable)?;
                (0..=MAX_EXACT_JS_NUMBER)
                    .contains(&value)
                    .then_some(value)
                    .ok_or(SessionUnavailable)
            };
            let role = match text("role")?.as_str() {
                "viewer" => Role::Viewer,
                "operator" => Role::Operator,
                "admin" => Role::Admin,
                _ => return Err(SessionUnavailable),
            };
            let removed_at: Option<String> =
                row.try_get("removed_at").map_err(|_| SessionUnavailable)?;
            if removed_at.as_ref().is_some_and(|value| value.len() != 24) {
                return Err(SessionUnavailable);
            }
            Ok(Entry {
                id: text("id")?,
                name: text("name")?,
                login: text("login")?,
                role,
                passkeys: count("passkeys")?,
                sessions: count("sessions")?,
                removed_at,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    tx.commit().await.map_err(|_| SessionUnavailable)?;
    Ok(Some(Maintainerships { items }))
}
