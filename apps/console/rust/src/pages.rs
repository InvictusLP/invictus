use crate::{
    reads::{Answer, Query, rows, unhex},
    server::{BAD, DOWN},
};
use axum::http::Uri;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

fn uuid(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                *b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        && (matches!(bytes[14], b'1'..=b'8')
            && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
            || bytes.iter().all(|b| matches!(b, b'0' | b'-'))
            || bytes.iter().all(|b| matches!(b, b'f' | b'F' | b'-')))
}

fn datetime(value: &str) -> bool {
    let Some(s) = value.strip_suffix('Z') else {
        return false;
    };
    if !s.is_ascii() || s.len() < 16 {
        return false;
    }
    let bytes = s.as_bytes();
    s.bytes().enumerate().all(|(i, b)| match i {
        4 | 7 => b == b'-',
        10 => b == b'T',
        13 | 16 => b == b':',
        19 => b == b'.',
        _ => b.is_ascii_digit(),
    }) && (s.len() == 16 || s.len() == 19 || s.len() > 20)
        && &bytes[11..13] < b"24".as_slice()
        && bytes[14] < b'6'
        && (s.len() == 16 || bytes[17] < b'6')
}

pub async fn page(tx: &Transaction<'_>, uri: &Uri) -> Answer {
    let (sql, fields, stamp, id) = match uri.path() {
        "/screenings" => (
            include_str!("sql/screenings.sql"),
            &["limit", "cursor"][..],
            "checkedAt",
            "id",
        ),
        "/traders" => (
            include_str!("sql/traders.sql"),
            &["limit", "cursor", "status"][..],
            "listedAt",
            "principalId",
        ),
        "/suspensions" => (
            include_str!("sql/suspensions.sql"),
            &["limit", "cursor", "open"][..],
            "openedAt",
            "id",
        ),
        _ => return Err(BAD),
    };
    let query = Query::parse(uri, fields)?;
    let limit = query.number("limit", 50, 100)?;
    let cursor = query
        .get("cursor")
        .map(|v| {
            if v.len() > 120 {
                return Err(BAD);
            }
            String::from_utf8(BASE64.decode(v).map_err(|_| BAD)?).map_err(|_| BAD)
        })
        .transpose()?;
    let (at, key) = if let Some(cursor) = cursor.as_deref() {
        let (at, id) = cursor.split_once('|').ok_or(BAD)?;
        if !uuid(id)
            || !datetime(at)
            || !tx
                .query_one("SELECT pg_input_is_valid($1,'timestamptz')", &[&at])
                .await?
                .try_get::<_, bool>(0)?
        {
            return Err(BAD);
        }
        (Some(at), Some(id))
    } else {
        (None, None)
    };
    let take = limit + 1;
    let mut items = match uri.path() {
        "/traders" => {
            rows(
                tx,
                sql,
                &[
                    &at,
                    &key,
                    &take,
                    &query.choice("status", &["listed", "paused", "delisted"])?,
                ],
            )
            .await?
        }
        "/suspensions" => {
            rows(
                tx,
                sql,
                &[
                    &at,
                    &key,
                    &take,
                    &(query.choice("open", &["true", "false"])? != Some("false")),
                ],
            )
            .await?
        }
        _ => rows(tx, sql, &[&at, &key, &take]).await?,
    };
    let limit = usize::try_from(limit).map_err(|_| BAD)?;
    let next = if items.len() > limit {
        items.truncate(limit);
        let last = items.last().ok_or(DOWN)?;
        Some(BASE64.encode(format!(
            "{}|{}",
            last[stamp].as_str().ok_or(DOWN)?,
            last[id].as_str().ok_or(DOWN)?
        )))
    } else {
        None
    };
    if uri.path() == "/screenings" {
        for item in &mut items {
            let hex = item["address"].as_str().ok_or(DOWN)?;
            item["address"] = Value::String(if item["vm"] == "evm" {
                format!("0x{hex}")
            } else {
                bs58::encode(unhex(hex)?).into_string()
            });
        }
    }
    Ok(json!({"items":items,"nextCursor":next}))
}

#[derive(Deserialize, Serialize)]
struct AuditCursor {
    t: String,
    id: String,
}

pub async fn audit(tx: &Transaction<'_>, uri: &Uri) -> Answer {
    let q = Query::parse(
        uri,
        &[
            "from", "to", "actorId", "action", "subject", "limit", "cursor",
        ],
    )?;
    let limit = q.number("limit", 50, 200)?;
    let actor = q.get("actorId");
    let subject = q.get("subject");
    let action = q.get("action");
    if actor.is_some_and(|id| !uuid(id))
        || subject.is_some_and(|s| !(1..=128).contains(&s.encode_utf16().count()))
        || action.is_some_and(|s| {
            s.len() > 64
                || !s.starts_with(|c: char| c.is_ascii_lowercase())
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_.-".contains(&b))
        })
    {
        return Err(BAD);
    }
    let cursor = q
        .get("cursor")
        .filter(|v| !v.is_empty())
        .map(|v| {
            if v.len() > 200 {
                return Err(BAD);
            }
            serde_json::from_slice::<AuditCursor>(&BASE64.decode(v).map_err(|_| BAD)?)
                .map_err(|_| BAD)
        })
        .transpose()?;
    let at = cursor.as_ref().map(|c| c.t.as_str());
    let id = cursor
        .as_ref()
        .map(|c| {
            if c.id.len() <= 19 && c.id.bytes().all(|b| b.is_ascii_digit()) {
                c.id.parse::<i64>().map_err(|_| BAD)
            } else {
                Err(BAD)
            }
        })
        .transpose()?;
    let from = q.get("from");
    let to = q.get("to");
    if [from, to, at].into_iter().flatten().any(|s| !datetime(s)) {
        return Err(BAD);
    }
    let span = tx
        .query_opt(include_str!("sql/window.sql"), &[&from, &to, &at])
        .await
        .map_err(|e| match e.code().map(|c| c.code()) {
            Some("22007" | "22008") => BAD,
            _ => e.into(),
        })?
        .ok_or(BAD)?;
    let from: &str = span.try_get(0)?;
    let to: &str = span.try_get(1)?;
    let items = rows(
        tx,
        include_str!("sql/audit.sql"),
        &[&from, &to, &actor, &action, &subject, &at, &id, &limit],
    )
    .await?;
    let next = if items.len() == usize::try_from(limit).map_err(|_| BAD)? {
        let last = items.last().ok_or(DOWN)?;
        let cursor = AuditCursor {
            t: last["occurredAt"].as_str().ok_or(DOWN)?.into(),
            id: last["id"].as_str().ok_or(DOWN)?.into(),
        };
        Some(BASE64.encode(serde_json::to_vec(&cursor).map_err(|_| DOWN)?))
    } else {
        None
    };
    Ok(json!({"items":items,"next":next}))
}
