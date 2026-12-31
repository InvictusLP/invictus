//! `GET /v1/me/alerts`: the account's alert rules, oldest first.
use axum::{
    extract::{RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Map, Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    body::{self, Field, Shape, optional, required},
    document::{Clock, Decimal, List, PublicId, Text, Whole, nullable, present},
    http::Problem,
    inbox::subject,
    input::{Input, SAFE_INTEGER},
    path::public_id,
    settings::Setting,
    store::{Param, Statement, parse},
    unix_seconds,
    write::{self, Route, Sent, Write, both},
};

const SUBJECTS: [&str; 5] = ["pool", "position", "token", "trader", "account"];

const COLUMNS: &str = "public_id AS id, kind, subject, condition, delivery, enabled,
  extract(epoch FROM muted_until)::bigint AS muted, extract(epoch FROM last_fired_at)::bigint AS fired, revision";

struct Query {
    /// The stored text of the subject asked for: none is the account itself.
    about: Option<Option<String>>,
    id: Option<String>,
    page: Page,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let about = input.subject("subject", &SUBJECTS, 0, 209);
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 100, 50);
    input.finish()?;
    Ok(Query {
        id: None,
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
        None if query.id.is_some() => {
            params.push(Param::Text(query.id.clone()));
            "AND public_id = $3::text"
        }
        None => "",
        Some(about) => {
            params.push(Param::Text(about));
            "AND subject IS NOT DISTINCT FROM $3::text"
        }
    };
    let sql = format!(
        "SELECT {COLUMNS}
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
    if query.id.is_some() {
        return rules
            .into_iter()
            .next()
            .ok_or_else(|| Problem::not_found("No such rule").into());
    }
    Ok(json!({"rules": rules, "nextCursor": next, "asOf": unix_seconds()?}))
}

pub(super) async fn one(
    State(state): State<super::State>,
    headers: HeaderMap,
    path: super::path::Parts,
) -> Response {
    let query = || {
        Ok(Query {
            about: None,
            id: Some(public_id(path)?),
            page: Page::new(None, 1)?,
        })
    };
    account::answer(state, &headers, "getTelegramRule", query, list).await
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listAlertRules", query, list).await
}

/// How many rules an account may keep; a deleted one does not count.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Alerts {
    max_rules: i64,
}

impl Setting for Alerts {
    const KEY: &str = "api.alerts";
    fn defaults() -> Value {
        json!({"maxRules": 100})
    }
    fn is_valid(&self) -> bool {
        (1..=1_000).contains(&self.max_rules)
    }
}

/// What a kind of rule is about, and the condition fields it needs: no others are taken.
struct Kind {
    name: &'static str,
    subjects: &'static [&'static str],
    needs: &'static [&'static str],
}

const fn kind(
    name: &'static str,
    subjects: &'static [&'static str],
    needs: &'static [&'static str],
) -> Kind {
    Kind {
        name,
        subjects,
        needs,
    }
}

const MOVE: &[&str] = &["thresholdPercent", "windowSeconds"];
static KINDS: [Kind; 16] = [
    kind("out-of-range", &["position"], &[]),
    kind("back-in-range", &["position"], &[]),
    kind("near-edge", &["position"], &["thresholdPercent"]),
    kind("fees-ready", &["position"], &[]),
    kind("value-moved", &["position"], MOVE),
    kind("closed-elsewhere", &["position"], &[]),
    kind(
        "price-level",
        &["token", "pool"],
        &["levelUsd", "direction"],
    ),
    kind("price-move", &["token", "pool"], MOVE),
    kind(
        "pool-metric",
        &["pool"],
        &["metric", "thresholdPercent", "windowSeconds"],
    ),
    kind("new-pool", &["token", "account"], &[]),
    kind("token-change", &["token"], &[]),
    kind("transaction", &["operation", "account"], &[]),
    kind("funds-moved", &["wallet"], &[]),
    kind("new-login", &["account"], &[]),
    kind("key-export", &["account"], &[]),
    kind("source-stale", &["pool", "account"], &[]),
];
static NAMES: [&str; KINDS.len()] = {
    let mut names = [""; KINDS.len()];
    let mut at = 0;
    while at < names.len() {
        names[at] = KINDS[at].name;
        at += 1;
    }
    names
};

const CONDITION: Shape = Shape::Closed(&[
    optional("thresholdPercent", Shape::Decimal),
    optional("levelUsd", Shape::Decimal),
    optional("direction", Shape::Choice(&["up", "down", "either"])),
    optional("windowSeconds", Shape::Numbers(&[300, 3_600, 86_400])),
    optional(
        "metric",
        Shape::Choice(&["fee-apr", "tvl", "volume", "liquidity"]),
    ),
]);
const CLOCK: Shape = Shape::Like(
    |text| Clock::try_from(text.to_owned()).is_ok(),
    r"Invalid string: must match pattern /^([01]\d|2[0-3]):[0-5]\d$/",
);
const DELIVERY: Shape = Shape::Object(&[
    required(
        "channels",
        Shape::List(&Shape::Choice(&["inbox", "telegram"]), 1, 2),
    ),
    required("cooldownSeconds", Shape::Whole(86_400)),
    required(
        "quietHours",
        Shape::Null(&Shape::Object(&[
            required("from", CLOCK),
            required("to", CLOCK),
            required("timeZone", Shape::Text(1, 64)),
        ])),
    ),
    required("digest", Shape::Choice(&["off", "daily"])),
]);
const SUBJECT_KINDS: &[&str] = &[
    "pool",
    "position",
    "wallet",
    "token",
    "operation",
    "account",
    "trader",
];
const NEW: Shape = Shape::Closed(&[
    required("kind", Shape::Choice(&NAMES)),
    required(
        "subject",
        Shape::Null(&Shape::Object(&[
            required("type", Shape::Choice(SUBJECT_KINDS)),
            required("id", Shape::Text(1, 200)),
        ])),
    ),
    required("condition", CONDITION),
    required("delivery", DELIVERY),
]);
const CHANGE: Shape = Shape::Closed(CHANGED);
const CHANGED: &[Field] = &[
    required("revision", Shape::Whole(SAFE_INTEGER)),
    optional("enabled", Shape::Flag),
    optional("mutedUntil", Shape::Null(&Shape::Whole(SAFE_INTEGER))),
    optional("condition", CONDITION),
    optional("delivery", DELIVERY),
];

fn kind_of(name: &str) -> Result<&'static Kind, Problem> {
    let known = KINDS.iter().find(|kind| kind.name == name);
    known.ok_or_else(|| Problem::refused("invalid_kind", "Unknown kind of rule"))
}

impl Kind {
    /// The condition the kind needs, exactly.
    fn check(&self, condition: &Map<String, Value>) -> Result<(), Problem> {
        let is_whole = condition.len() == self.needs.len()
            && self.needs.iter().all(|need| condition.contains_key(*need));
        if is_whole {
            return Ok(());
        }
        let needs = if self.needs.is_empty() {
            "no condition".to_owned()
        } else {
            self.needs.join(", ")
        };
        let title = format!("A {} rule needs exactly: {needs}", self.name);
        Err(Problem::refused("invalid_condition", title))
    }

    /// The stored text of a subject, `type:id`, or nothing for the account itself.
    fn subject(&self, about: Option<&About>) -> Result<Option<String>, Problem> {
        let refused = |title: String| Problem::refused("invalid_subject", title);
        let name = about.map_or("account", |about| about.kind.as_str());
        if !self.subjects.contains(&name) {
            return Err(refused(format!(
                "A {} rule is not about a {name}",
                self.name
            )));
        }
        let Some(about) = about.filter(|_| name != "account") else {
            return Ok(None);
        };
        // The characters JavaScript's `\s` stands for.
        let is_space = |c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}');
        if about.id.contains(is_space) {
            return Err(refused("The subject id has a space".to_owned()));
        }
        Ok(Some(format!("{name}:{}", about.id)))
    }
}

#[derive(Deserialize)]
struct About {
    #[serde(rename = "type")]
    kind: String,
    id: String,
}

#[derive(Deserialize)]
struct New {
    kind: String,
    subject: Option<About>,
    condition: Map<String, Value>,
    delivery: Value,
}

const OWNER: &str = "nullif(current_setting('app.principal_id', true), '')::uuid";

#[derive(Deserialize)]
struct Held {
    n: i64,
}

fn text(json: &impl Serialize) -> Result<Param, ReadError> {
    let text = serde_json::to_string(json).map_err(|_| ReadError::InvalidOutput)?;
    Ok(Param::Text(Some(text)))
}

/// The account's row is locked, so two rules made at once cannot both pass the count.
async fn insert(state: &super::State, write: &mut Write, new: New) -> Result<Value, ReadError> {
    let kind = kind_of(&new.kind)?;
    kind.check(&new.condition)?;
    let subject = kind.subject(new.subject.as_ref())?;
    let most = state.settings.now().alerts.max_rules;
    let lock = format!("SELECT 1 AS n FROM users.principals WHERE id = {OWNER} FOR UPDATE");
    write.first::<Held>(&lock, Vec::new()).await?;
    let count = "SELECT count(*) AS n FROM alert.rules WHERE deleted_at IS NULL";
    let held: Option<Held> = write.first(count, Vec::new()).await?;
    if held.ok_or(ReadError::InvalidOutput)?.n >= most {
        return Err(Problem::conflict("rule_limit", format!("At most {most} rules")).into());
    }
    let sql = format!(
        "INSERT INTO alert.rules (principal_id, kind, subject, condition, delivery, schema_version)
         VALUES ({OWNER}, $1::text, $2::text, $3::text::jsonb, $4::text::jsonb, 1) RETURNING {COLUMNS}"
    );
    let params = vec![
        kind.name.into(),
        Param::Text(subject),
        text(&new.condition)?,
        text(&new.delivery)?,
    ];
    let row: Option<Row> = write.first(&sql, params).await?;
    row.ok_or(ReadError::InvalidOutput)?.wire()
}

pub(super) async fn create(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("createAlertRule", "post /v1/me/alerts", StatusCode::CREATED);
    write::answer(state, sent, route, |_, sent| body::take(sent, &NEW), insert).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    revision: i64,
    enabled: Option<bool>,
    /// Null unmutes the rule; left out, it stays as it is.
    #[serde(default, deserialize_with = "present")]
    muted_until: Option<Option<i64>>,
    condition: Option<Map<String, Value>>,
    delivery: Option<Value>,
}

#[derive(Deserialize)]
struct Current {
    kind: String,
    revision: i64,
}

/// Changes a rule on the revision the caller read; what is left out stays.
async fn change(
    _: &super::State,
    write: &mut Write,
    (id, change): (String, Change),
) -> Result<Value, ReadError> {
    let find = "SELECT kind, revision FROM alert.rules WHERE public_id = $1::text AND deleted_at IS NULL FOR UPDATE";
    let current: Option<Current> = write.first(find, vec![id.as_str().into()]).await?;
    let current = current.ok_or_else(|| Problem::not_found("Not found"))?;
    if current.revision != change.revision {
        let title = "The rule changed since it was read";
        return Err(Problem::conflict("stale_revision", title).into());
    }
    if let Some(condition) = &change.condition {
        kind_of(&current.kind)?.check(condition)?;
    }
    let sql = format!(
        "UPDATE alert.rules SET
           enabled = coalesce($2::text::boolean, enabled),
           muted_until = CASE WHEN $3::text::boolean THEN to_timestamp($4::text::bigint) ELSE muted_until END,
           condition = coalesce($5::text::jsonb, condition),
           delivery = coalesce($6::text::jsonb, delivery),
           revision = revision + 1
         WHERE public_id = $1::text RETURNING {COLUMNS}"
    );
    let written = |value: Option<Param>| value.unwrap_or(Param::Text(None));
    let params = vec![
        id.as_str().into(),
        Param::Text(change.enabled.map(|on| on.to_string())),
        Param::Text(Some(change.muted_until.is_some().to_string())),
        Param::Text(change.muted_until.flatten().map(|at| at.to_string())),
        written(change.condition.as_ref().map(text).transpose()?),
        written(change.delivery.as_ref().map(text).transpose()?),
    ];
    let row: Option<Row> = write.first(&sql, params).await?;
    row.ok_or(ReadError::InvalidOutput)?.wire()
}

pub(super) async fn update(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "updateAlertRule",
        "patch /v1/me/alerts/{id}",
        StatusCode::OK,
    );
    let internal = state.telegram.is_some();
    let parse = |path, sent: Option<&Value>| {
        if internal
            && sent.and_then(Value::as_object).is_some_and(|fields| {
                fields
                    .keys()
                    .any(|k| !matches!(k.as_str(), "revision" | "enabled" | "mutedUntil"))
            })
        {
            return Err(Problem::refused("invalid_request", "Invalid request"));
        }
        both(public_id(path), body::take(sent, &CHANGE))
    };
    write::answer(state, sent, route, parse, change).await
}

/// Takes a rule from the account's view and from evaluation; its notifications stay.
async fn delete(_: &super::State, write: &mut Write, id: String) -> Result<Value, ReadError> {
    let sql = "UPDATE alert.rules SET deleted_at = now(), enabled = false, revision = revision + 1
      WHERE public_id = $1::text AND deleted_at IS NULL";
    if write.run(sql, vec![id.as_str().into()]).await? == 0 {
        return Err(Problem::not_found("Not found").into());
    }
    Ok(Value::Null)
}

pub(super) async fn remove(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "deleteAlertRule",
        "delete /v1/me/alerts/{id}",
        StatusCode::NO_CONTENT,
    );
    write::answer(state, sent, route, |path, _| public_id(path), delete).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_has_the_condition_and_the_subject_of_its_kind() {
        let checked = |kind: &str, condition: Value| {
            kind_of(kind).and_then(|kind| kind.check(condition.as_object().unwrap()))
        };
        assert!(checked("near-edge", json!({"thresholdPercent": "5"})).is_ok());
        assert!(checked("out-of-range", json!({})).is_ok());
        assert!(checked("near-edge", json!({})).is_err());
        assert!(checked("out-of-range", json!({"thresholdPercent": "5"})).is_err());
        assert!(checked("price-level", json!({"levelUsd": "1", "metric": "tvl"})).is_err());
        assert!(checked("nonsense", json!({})).is_err());

        let stored = |kind: &str, about: Option<(&str, &str)>| {
            let about = about.map(|(kind, id)| About {
                kind: kind.to_owned(),
                id: id.to_owned(),
            });
            kind_of(kind).and_then(|kind| kind.subject(about.as_ref()))
        };
        let position = Some("position:abc".to_owned());
        assert_eq!(
            stored("fees-ready", Some(("position", "abc"))),
            Ok(position)
        );
        assert_eq!(stored("new-login", None), Ok(None));
        assert_eq!(stored("new-pool", Some(("account", "a b"))), Ok(None));
        assert!(stored("fees-ready", Some(("pool", "x"))).is_err());
        assert!(stored("fees-ready", None).is_err());
        assert!(stored("funds-moved", Some(("wallet", "a\u{a0}b"))).is_err());
        for kind in &KINDS {
            assert!(
                kind.subjects
                    .iter()
                    .all(|name| SUBJECT_KINDS.contains(name))
            );
        }
    }
}
