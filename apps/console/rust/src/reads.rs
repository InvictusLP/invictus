use crate::{
    Maintainer, maintainers, overview, pages,
    server::{BAD, DOWN, Problem},
    settings::{self, Settings},
};
use axum::http::Uri;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio_postgres::{Transaction, types::ToSql};

pub type Answer = Result<Value, Problem>;
type Params<'a> = &'a [&'a (dyn ToSql + Sync)];
pub struct Query(BTreeMap<String, String>);
impl Query {
    pub fn parse(uri: &Uri, names: &[&str]) -> Result<Self, Problem> {
        let mut values = BTreeMap::new();
        for (name, v) in url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()) {
            if !names.contains(&name.as_ref())
                || values.insert(name.into_owned(), v.into_owned()).is_some()
            {
                return Err(BAD);
            }
        }
        Ok(Self(values))
    }
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name).map(String::as_str)
    }
    pub fn number(&self, name: &str, default: i64, max: i64) -> Result<i64, Problem> {
        self.get(name)
            .map_or(Ok(default), |s| integer(s, max).ok_or(BAD))
    }
    pub fn choice<'a>(&'a self, key: &str, choices: &[&str]) -> Result<Option<&'a str>, Problem> {
        let choice = self.get(key);
        if choice.is_some_and(|v| !choices.contains(&v)) {
            return Err(BAD);
        }
        Ok(choice)
    }
}

fn integer(s: &str, max: i64) -> Option<i64> {
    s.trim().parse().ok().filter(|n| (1..=max).contains(n))
}

async fn document(tx: &Transaction<'_>, sql: &str, params: Params<'_>) -> Answer {
    let row = tx.query_one(sql, params).await?;
    let text: &str = row.try_get(0)?;
    if text.len() > 8 * 1024 * 1024 {
        return Err(DOWN);
    }
    serde_json::from_str(text).map_err(|_| DOWN)
}

// Only bundled SQL is interpolated. All request data is bound separately.
pub async fn rows(
    tx: &Transaction<'_>,
    sql: &'static str,
    params: Params<'_>,
) -> Result<Vec<Value>, Problem> {
    let sql = format!("SELECT coalesce(json_agg(item),'[]')::text FROM ({sql}) item");
    let Value::Array(items) = document(tx, &sql, params).await? else {
        return Err(DOWN);
    };
    Ok(items)
}

pub async fn answer(
    tx: &Transaction<'_>,
    uri: &Uri,
    body: Option<&[u8]>,
    actor: &Maintainer,
    settings: &Settings,
) -> Answer {
    let path = uri.path();
    let parts = path.split('/').skip(1).collect::<Vec<_>>();
    let items = match parts.as_slice() {
        ["livez" | "readyz"] => return Ok(json!({"status":"ok"})),
        ["me"] => return serde_json::to_value(actor).map_err(|_| DOWN),
        ["maintainers"] => {
            return serde_json::to_value(maintainers::roster(tx).await?).map_err(|_| DOWN);
        }
        ["overview"] => return serde_json::to_value(overview::counts(tx).await?).map_err(|_| DOWN),
        ["access", "invitations"] => rows(tx, include_str!("sql/invitations.sql"), &[]).await?,
        ["access", "rules"] => rows(tx, include_str!("sql/rules.sql"), &[]).await?,
        ["announcements"] => rows(tx, include_str!("sql/announcements.sql"), &[]).await?,
        ["banners"] => rows(tx, include_str!("sql/banners.sql"), &[]).await?,
        ["explorers"] => rows(tx, include_str!("sql/explorers.sql"), &[]).await?,
        ["flags"] => rows(tx, include_str!("sql/flags.sql"), &[]).await?,
        ["hooks"] => {
            let query = Query::parse(uri, &["review"])?;
            let review = query.choice("review", &["unchecked", "allowed", "blocked"])?;
            rows(tx, include_str!("sql/hooks.sql"), &[&review]).await?
        }
        ["token-lists", "verified"] => rows(tx, include_str!("sql/tokens.sql"), &[]).await?,
        ["token-lists", _] => return Err(Problem(404, "No such list")),
        ["integrity", "checks"] => rows(tx, include_str!("sql/checks.sql"), &[]).await?,
        ["integrity", "checks", id, "mismatches"] => {
            let id = integer(id, 9007199254740991).ok_or(Problem(404, "No such check"))?;
            let sql = "SELECT subject,field,stored,onchain FROM system.check_mismatches WHERE check_id=$1 ORDER BY id LIMIT 201";
            let mut items = rows(tx, sql, &[&id]).await?;
            let truncated = items.len() > 200;
            items.truncate(200);
            return Ok(json!({"items":items,"truncated":truncated}));
        }
        ["settings"] => return settings::read(tx, None).await,
        ["settings", key, action] => {
            if !settings::valid_key(key) {
                return Err(BAD);
            }
            match *action {
                "history" => rows(tx, include_str!("sql/history.sql"), &[key]).await?,
                "check" => return settings::read(tx, Some((key, body.ok_or(BAD)?))).await,
                _ => return Err(Problem(404, "Not found")),
            }
        }
        ["health"] => {
            return document(
                tx,
                include_str!("sql/health.sql"),
                &[
                    &settings.number("console.health", "staleAfterSeconds")?,
                    &settings.number("console.health", "windowHours")?,
                ],
            )
            .await;
        }
        ["analytics", "signups"] => {
            return document(
                tx,
                include_str!("sql/signups.sql"),
                &[&settings.number("console.analytics", "windowDays")?],
            )
            .await;
        }
        ["deliveries"] => {
            return document(
                tx,
                include_str!("sql/deliveries.sql"),
                &[&settings.number("console.deliveries", "windowHours")?],
            )
            .await;
        }
        ["operations", "stuck"] => {
            return document(
                tx,
                include_str!("sql/operations.sql"),
                &[
                    &settings.number("console.operations", "stuckAfterMinutes")?,
                    &settings.number("console.operations", "limit")?,
                ],
            )
            .await;
        }
        ["queues"] => return document(tx, include_str!("sql/queues.sql"), &[]).await,
        ["screenings" | "suspensions" | "traders"] => return pages::page(tx, uri).await,
        ["audit"] => return pages::audit(tx, uri).await,
        ["audit", "verify"] => {
            let last = Query::parse(uri, &["last"])?.number("last", 10000, 100000)?;
            return document(tx, include_str!("sql/verify.sql"), &[&last]).await;
        }
        ["sanctions"] | ["sanctions", "lookup"] => {
            let (vm, address) = if path == "/sanctions" {
                (None, None)
            } else {
                let query = Query::parse(uri, &["address"])?;
                let text = query.get("address").ok_or(BAD)?.trim();
                if let Some(hex) = text.strip_prefix("0x") {
                    if hex.len() != 40 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                        return Err(BAD);
                    }
                    (Some("evm"), Some(unhex(hex)?))
                } else {
                    if !(32..=44).contains(&text.len()) {
                        return Err(BAD);
                    }
                    let address = bs58::decode(text).into_vec().map_err(|_| BAD)?;
                    if address.len() != 32 {
                        return Err(BAD);
                    }
                    (Some("svm"), Some(address))
                }
            };
            return document(tx, include_str!("sql/sanctions.sql"), &[&vm, &address]).await;
        }
        _ => return Err(Problem(404, "Not found")),
    };
    Ok(json!({"items":items}))
}

pub fn unhex(text: &str) -> Result<Vec<u8>, Problem> {
    text.as_bytes()
        .chunks(2)
        .map(|b| u8::from_str_radix(std::str::from_utf8(b).map_err(|_| BAD)?, 16).map_err(|_| BAD))
        .collect()
}
