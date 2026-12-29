//! `GET /v1/me/alerts`: the account's alert rules, oldest first.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    document::{Clock, Decimal, List, PublicId, Text, Whole, nullable, present},
    http::Problem,
    inbox::subject,
    input::Input,
    store::{Param, Statement, parse},
    unix_seconds,
};

const SUBJECTS: [&str; 5] = ["pool", "position", "token", "trader", "account"];

struct Query {
    /// The stored text of the subject asked for: none is the account itself.
    about: Option<Option<String>>,
    page: Page,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let about = input.subject("subject", &SUBJECTS, 0, 209);
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 100, 50);
    input.finish()?;
    Ok(Query {
        about: about.map(|(kind, id)| (kind != "account").then(|| format!("{kind}:{id}"))),
        page: Page::new(cursor.as_deref(), limit)?,
    })
}

fn window<'de, D: Deserializer<'de>>(from: D) -> Result<Option<u32>, D::Error> {
    match u32::deserialize(from)? {
        seconds @ (300 | 3_600 | 86_400) => Ok(Some(seconds)),
        _ => Err(D::Error::custom("not a window")),
    }
}

fn cooldown<'de, D: Deserializer<'de>>(from: D) -> Result<u32, D::Error> {
    match u32::deserialize(from)? {
        seconds @ ..=86_400 => Ok(seconds),
        _ => Err(D::Error::custom("not a cooldown")),
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Up,
    Down,
    Either,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Metric {
    FeeApr,
    Tvl,
    Volume,
    Liquidity,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Condition {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    threshold_percent: Option<Decimal>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    level_usd: Option<Decimal>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    direction: Option<Direction>,
    #[serde(
        default,
        deserialize_with = "window",
        skip_serializing_if = "Option::is_none"
    )]
    window_seconds: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    metric: Option<Metric>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Channel {
    Inbox,
    Telegram,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Digest {
    Off,
    Daily,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Quiet {
    from: Clock,
    to: Clock,
    time_zone: Text<1, 64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    channels: List<Channel, 1, 2>,
    #[serde(deserialize_with = "cooldown")]
    cooldown_seconds: u32,
    #[serde(deserialize_with = "nullable")]
    quiet_hours: Option<Quiet>,
    digest: Digest,
}

#[derive(Deserialize)]
struct Row {
    id: PublicId,
    kind: String,
    subject: Option<String>,
    condition: Condition,
    delivery: Delivery,
    enabled: bool,
    muted: Option<Whole>,
    fired: Option<Whole>,
    revision: Whole,
}

impl Row {
    fn wire(&self) -> Result<Value, ReadError> {
        Ok(json!({
            "id": self.id,
            "kind": self.kind,
            "subject": self.subject.as_deref().map(subject).transpose()?,
            "condition": self.condition,
            "delivery": self.delivery,
            "enabled": self.enabled,
            "mutedUntil": self.muted,
            "lastFiredAt": self.fired,
            "revision": self.revision,
        }))
    }
}

async fn list(state: super::State, caller: Caller, query: Query) -> Result<Value, ReadError> {
    let mut params = query.page.params();
    let about = match query.about {
        None => "",
        Some(about) => {
            params.push(Param::Text(about));
            "AND subject IS NOT DISTINCT FROM $3::text"
        }
    };
    let sql = format!(
        "SELECT public_id AS id, kind, subject, condition, delivery, enabled,
           extract(epoch FROM muted_until)::bigint AS muted, extract(epoch FROM last_fired_at)::bigint AS fired, revision
         FROM alert.rules WHERE deleted_at IS NULL {about}
         ORDER BY alert.rules.id LIMIT $1::bigint OFFSET $2::bigint"
    );
    let [mut rows] = state
        .store
        .read_as(&caller, [Statement::new(sql, params)])
        .await?;
    let next = query.page.cut(&mut rows);
    let rules = parse::<Row>(&rows)?
        .iter()
        .map(Row::wire)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"rules": rules, "nextCursor": next, "asOf": unix_seconds()?}))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listAlertRules", query, list).await
}
