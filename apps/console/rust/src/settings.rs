use crate::{
    SessionLimits,
    access::Network,
    server::{BAD, DOWN, Problem},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use tokio_postgres::{Client, Transaction};

const ACCESS: &str = "console.access";
fn defaults() -> BTreeMap<String, Value> {
    BTreeMap::from([
        (
            ACCESS.into(),
            json!({"sessionIdleMs":3600000,"sessionAbsoluteMs":28800000,"ipAllowlist":[],"perMinute":120}),
        ),
        (
            "console.health".into(),
            json!({"staleAfterSeconds":120,"windowHours":24}),
        ),
        ("console.analytics".into(), json!({"windowDays":30})),
        (
            "console.operations".into(),
            json!({"stuckAfterMinutes":30,"limit":100}),
        ),
        ("console.deliveries".into(), json!({"windowHours":24})),
    ])
}

pub struct Settings(BTreeMap<String, Value>);
impl Settings {
    pub async fn load(db: &Client) -> Result<Self, Problem> {
        let mut values = defaults();
        let keys = values.keys().cloned().collect::<Vec<_>>();
        for row in db
            .query(
                "SELECT key,value::text FROM system.settings WHERE key=ANY($1)",
                &[&keys],
            )
            .await?
        {
            let key: String = row.try_get(0)?;
            let value = serde_json::from_str(row.try_get(1)?).map_err(|_| DOWN)?;
            if issues(&key, &value).is_empty() {
                values.insert(key, value);
            }
        }
        Ok(Self(values))
    }
    pub fn number(&self, key: &str, field: &str) -> Result<i32, Problem> {
        self.0
            .get(key)
            .and_then(|v| v.get(field))
            .and_then(Value::as_i64)
            .and_then(|n| i32::try_from(n).ok())
            .ok_or(DOWN)
    }
    pub fn limits(&self) -> Result<SessionLimits, Problem> {
        SessionLimits::new(
            self.number(ACCESS, "sessionIdleMs")?.into(),
            self.number(ACCESS, "sessionAbsoluteMs")?.into(),
        )
        .ok_or(DOWN)
    }
    pub fn access(&self) -> Result<(Vec<Network>, u16), Problem> {
        let ranges = self
            .0
            .get(ACCESS)
            .and_then(|v| v["ipAllowlist"].as_array())
            .ok_or(DOWN)?
            .iter()
            .map(|v| Network::parse(v.as_str()?))
            .collect::<Option<Vec<_>>>()
            .ok_or(DOWN)?;
        Ok((
            ranges,
            u16::try_from(self.number(ACCESS, "perMinute")?).map_err(|_| DOWN)?,
        ))
    }
}

fn kind(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::String(_)) => "string",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Array(_)) => "array",
        Some(Value::Number(_)) => "number",
        Some(Value::Object(_)) => "object",
        Some(Value::Null) => "null",
    }
}

fn issues(key: &str, value: &Value) -> Vec<Value> {
    let fields: &[(&str, i64, i64)] = match key {
        ACCESS => &[
            ("sessionIdleMs", 60000, 86400000),
            ("sessionAbsoluteMs", 60000, 86400000),
            ("ipAllowlist", 0, 200),
            ("perMinute", 1, 10000),
        ],
        "console.health" => &[("staleAfterSeconds", 5, 86400), ("windowHours", 1, 168)],
        "console.analytics" => &[("windowDays", 1, 366)],
        "console.operations" => &[("stuckAfterMinutes", 1, 10080), ("limit", 1, 500)],
        "console.deliveries" => &[("windowHours", 1, 720)],
        _ => return vec![json!({"path":"","message":"Unknown setting"})],
    };
    let Some(map) = value.as_object() else {
        return vec![
            json!({"path":"","message":format!("Invalid input: expected object, received {}",kind(Some(value)))}),
        ];
    };
    let mut errors = vec![];
    for &(field, min, max) in fields {
        let v = map.get(field);
        if field == "ipAllowlist" {
            if let Some(list) = v.and_then(Value::as_array) {
                for (i, item) in list.iter().enumerate() {
                    if item.as_str().and_then(Network::parse).is_none() {
                        errors.push(
                            json!({"path":format!("ipAllowlist.{i}"),"message":"Invalid input"}),
                        );
                    }
                }
                if list.len() > 200 {
                    errors.push(json!({"path":field,"message":"Too big: expected array to have <=200 items"}));
                }
            } else {
                errors.push(json!({"path":field,"message":format!("Invalid input: expected array, received {}",kind(v))}));
            }
            continue;
        }
        let message = match v.and_then(Value::as_i64) {
            Some(n) if n < min => format!("Too small: expected number to be >={min}"),
            Some(n) if n > max => format!("Too big: expected number to be <={max}"),
            Some(_) => continue,
            None if kind(v) == "number" => "Invalid input: expected int, received number".into(),
            None => format!("Invalid input: expected number, received {}", kind(v)),
        };
        errors.push(json!({"path":field,"message":message}));
    }
    let extra = map
        .keys()
        .filter(|k| !fields.iter().any(|f| f.0 == *k))
        .map(|k| format!("\"{k}\""))
        .collect::<Vec<_>>();
    if !extra.is_empty() {
        let noun = if extra.len() == 1 { "key" } else { "keys" };
        errors
            .push(json!({"path":"","message":format!("Unrecognized {noun}: {}",extra.join(", "))}));
    }
    if key == ACCESS
        && extra.is_empty()
        && fields.iter().all(|(field, _, _)| {
            if *field == "ipAllowlist" {
                value[*field].as_array().is_some_and(|items| {
                    items
                        .iter()
                        .all(|v| v.as_str().and_then(Network::parse).is_some())
                })
            } else {
                value[*field].as_i64().is_some()
            }
        })
        && value["sessionIdleMs"].as_i64() > value["sessionAbsoluteMs"].as_i64()
    {
        errors.push(json!({"path":"","message":"idle must not exceed absolute"}));
    }
    errors
}

fn diff(path: &str, before: Option<&Value>, after: Option<&Value>, changes: &mut Vec<Value>) {
    if let (Some(Value::Object(a)), Some(Value::Object(b))) = (before, after) {
        for k in a.keys().chain(b.keys()).collect::<BTreeSet<_>>() {
            let next = if path.is_empty() {
                k.clone()
            } else {
                format!("{path}.{k}")
            };
            diff(&next, a.get(k), b.get(k), changes);
        }
    } else if before != after {
        let mut change = json!({"path":path});
        if let Some(v) = before {
            change["before"] = v.clone()
        }
        if let Some(v) = after {
            change["after"] = v.clone()
        }
        changes.push(change);
    }
}

pub fn valid_key(key: &str) -> bool {
    key.contains('.')
        && key.split('.').all(|part| {
            part.starts_with(|c: char| c.is_ascii_lowercase())
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        })
}

pub async fn read(tx: &Transaction<'_>, preview: Option<(&str, &[u8])>) -> Result<Value, Problem> {
    let registry = defaults();
    let mut items = BTreeMap::new();
    for (key, value) in &registry {
        items.insert(
            key.clone(),
            json!({"key":key,"value":value,"editable":true,"revision":"0"}),
        );
    }
    let key = preview.map(|p| p.0);
    let sql = "SELECT key,value::text,revision::text FROM system.settings WHERE $1::text IS NULL OR key=$1";
    for row in tx.query(sql, &[&key]).await? {
        let key: String = row.try_get(0)?;
        let value: Value = serde_json::from_str(row.try_get(1)?).map_err(|_| DOWN)?;
        let revision: &str = row.try_get(2)?;
        items.insert(key.clone(),json!({"key":key,"value":value,"editable":registry.contains_key(&key),"revision":revision}));
    }
    if let Some((key, bytes)) = preview {
        let body: Value = serde_json::from_slice(bytes).map_err(|_| BAD)?;
        let value = body
            .get("value")
            .filter(|_| body.as_object().is_some_and(|m| m.len() == 1))
            .ok_or(BAD)?;
        if !registry.contains_key(key) {
            return Err(Problem(422, "This setting has no registered schema"));
        }
        let current = items.get(key).ok_or(DOWN)?;
        let errors = issues(key, value);
        let mut changes = vec![];
        diff("", current.get("value"), Some(value), &mut changes);
        return Ok(
            json!({"valid":errors.is_empty(),"issues":errors,"changes":changes,"revision":current["revision"]}),
        );
    }
    Ok(json!({"items":items.into_values().collect::<Vec<_>>()}))
}
