//! `GET /v1/me/settings`: the account's settings with the defaults filled in, their bounds and the revision a change is
//! made on. The row holds only what the user changed.
use std::collections::BTreeMap;

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    body::{self, CHAIN, Field, Shape, optional, required},
    document::{Chain, Currency, Decimal, List, Map, Slippage, Text, Units, Whole, nullable},
    http::{Issue, Problem},
    input::SAFE_INTEGER,
    ratio,
    settings::Setting,
    store::{Param, Statement, parse},
    unix_seconds,
    write::{self, Route, Sent, Write},
};

const READ: &str = "
SELECT data, revision FROM settings.preferences
WHERE principal_id = nullif(current_setting('app.principal_id', true), '')::uuid";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Speed {
    Standard,
    Fast,
    Turbo,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Exit {
    Auto,
    Native,
    Stable,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Alerts {
    out_of_range: bool,
    near_edge: bool,
    fees_ready: bool,
    transactions: bool,
}

fn deadline<'de, D: Deserializer<'de>>(from: D) -> Result<u32, D::Error> {
    match u32::deserialize(from)? {
        seconds @ (30 | 60 | 120 | 300) => Ok(seconds),
        _ => Err(D::Error::custom("not a deadline")),
    }
}

/// Every setting the server applies.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    slippage_percent: Slippage,
    swap_slippage_percent: Slippage,
    max_swap_loss_percent: Decimal,
    price_impact_percent: Decimal,
    #[serde(deserialize_with = "deadline")]
    deadline_seconds: u32,
    abort_on_tick_drift: bool,
    priority: Speed,
    #[serde(deserialize_with = "nullable")]
    max_gas_usd: Option<Decimal>,
    #[serde(deserialize_with = "nullable")]
    gas_reserve: Option<Map<Chain, Units, 10>>,
    auto_wrap_native: bool,
    zap_auto_balance: bool,
    exit_asset: Exit,
    confirm_transactions: bool,
    display_currency: Currency,
    explorers: Map<Chain, Text<1, 40>, 10>,
    alerts: Alerts,
    pair_inversions: Map<Text<1, 200>, bool, 200>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Bound {
    Range { min: Decimal, max: Decimal },
    Options { options: List<Text<0, 40>, 0, 20> },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Preferences {
    defaults: Document,
    bounds: BTreeMap<Text<0, 64>, Bound>,
}

impl Preferences {
    /// The defaults with `changes` on top. A stored value that no longer fits is a fault, never repaired.
    fn with(&self, changes: impl IntoIterator<Item = (String, Value)>) -> Option<Document> {
        let mut fields = match serde_json::to_value(&self.defaults) {
            Ok(Value::Object(fields)) => fields,
            _ => return None,
        };
        fields.extend(changes);
        serde_json::from_value(Value::Object(fields)).ok()
    }

    /// Whether a bound is one its setting can be held to.
    fn holds(&self, defaults: &Value, field: &str, bound: &Bound) -> bool {
        let Some(default) = defaults.get(field) else {
            return false;
        };
        let accepts = |value: Value| self.with([(field.to_owned(), value)]).is_some();
        match bound {
            Bound::Range { min, max } => {
                let (Ok(low), Ok(high)) = (ratio::read(&min.0), ratio::read(&max.0)) else {
                    return false;
                };
                !ratio::less(&high, &low) && (!default.is_string() || accepts(json!(min)))
            }
            Bound::Options { options } => {
                let shown = default
                    .as_str()
                    .map_or_else(|| default.to_string(), str::to_owned);
                options.0.iter().any(|option| option.0 == shown)
                    && options.0.iter().all(|Text(option)| {
                        let number = option.parse::<u32>().ok().filter(|_| default.is_number());
                        accepts(number.map_or_else(|| json!(option), Value::from))
                    })
            }
        }
    }
}

impl Setting for Preferences {
    const KEY: &str = "api.preferences";
    fn defaults() -> Value {
        json!({
            "defaults": {
                "slippagePercent": "auto", "swapSlippagePercent": "auto", "maxSwapLossPercent": "0.5",
                "priceImpactPercent": "3", "deadlineSeconds": 60, "abortOnTickDrift": true, "priority": "standard",
                "maxGasUsd": "5", "gasReserve": null, "autoWrapNative": true, "zapAutoBalance": true,
                "exitAsset": "auto", "confirmTransactions": true, "displayCurrency": "USD", "explorers": {},
                "alerts": {"outOfRange": true, "nearEdge": true, "feesReady": false, "transactions": true},
                "pairInversions": {},
            },
            "bounds": {
                "slippagePercent": {"min": "0.01", "max": "50"},
                "swapSlippagePercent": {"min": "0.01", "max": "50"},
                "maxSwapLossPercent": {"min": "0.01", "max": "10"},
                "priceImpactPercent": {"min": "0.01", "max": "50"},
                "maxGasUsd": {"min": "0.01", "max": "1000"},
                "deadlineSeconds": {"options": ["30", "60", "120", "300"]},
                "priority": {"options": ["standard", "fast", "turbo"]},
                "exitAsset": {"options": ["auto", "native", "stable"]},
            },
        })
    }
    fn is_valid(&self) -> bool {
        serde_json::to_value(&self.defaults).is_ok_and(|defaults| {
            self.bounds
                .iter()
                .all(|(field, bound)| self.holds(&defaults, &field.0, bound))
        })
    }
}

#[derive(Default, Deserialize)]
struct Row {
    data: BTreeMap<String, Value>,
    revision: Whole,
}

/// The settings in force, given what the row holds.
fn document(preferences: &Preferences, row: &Row) -> Result<Value, ReadError> {
    let settings = preferences.with(row.data.clone());
    Ok(json!({
        "settings": settings.ok_or(ReadError::Unstated)?,
        "defaults": preferences.defaults,
        "bounds": preferences.bounds,
        "revision": row.revision,
        "asOf": unix_seconds()?,
    }))
}

async fn read(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let statement = Statement::new(READ, Vec::new());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let row = parse::<Row>(&rows)?.pop().unwrap_or_default();
    document(&state.settings.now().preferences, &row)
}

pub(super) async fn handle(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getSettings", || Ok(()), read).await
}

const SLIPPAGE: Shape = Shape::Null(&Shape::Or("auto"));
const PERCENT: Shape = Shape::Null(&Shape::Decimal);
const FLAG: Shape = Shape::Null(&Shape::Flag);
/// In the order a refusal names them.
const CHANGED: &[Field] = &[
    optional("slippagePercent", SLIPPAGE),
    optional("swapSlippagePercent", SLIPPAGE),
    optional("maxSwapLossPercent", PERCENT),
    optional("priceImpactPercent", PERCENT),
    optional(
        "deadlineSeconds",
        Shape::Null(&Shape::Numbers(&[30, 60, 120, 300])),
    ),
    optional("abortOnTickDrift", FLAG),
    optional(
        "priority",
        Shape::Null(&Shape::Choice(&["standard", "fast", "turbo"])),
    ),
    optional("maxGasUsd", Shape::Null(&Shape::Or("off"))),
    optional(
        "gasReserve",
        Shape::Null(&Shape::Map(&CHAIN, &Shape::Units, 10)),
    ),
    optional("autoWrapNative", FLAG),
    optional("zapAutoBalance", FLAG),
    optional(
        "exitAsset",
        Shape::Null(&Shape::Choice(&["auto", "native", "stable"])),
    ),
    optional("confirmTransactions", FLAG),
    optional(
        "displayCurrency",
        Shape::Null(&Shape::Like(
            |text| Currency::try_from(text.to_owned()).is_ok(),
            "Invalid string: must match pattern /^[A-Z]{3}$/",
        )),
    ),
    optional(
        "explorers",
        Shape::Null(&Shape::Map(&CHAIN, &Shape::Text(1, 40), 10)),
    ),
    optional(
        "alerts",
        Shape::Null(&Shape::Object(&[
            required("outOfRange", Shape::Flag),
            required("nearEdge", Shape::Flag),
            required("feesReady", Shape::Flag),
            required("transactions", Shape::Flag),
        ])),
    ),
    optional(
        "pairInversions",
        Shape::Null(&Shape::Map(&Shape::Text(1, 200), &Shape::Flag, 200)),
    ),
];
const CHANGE: Shape = Shape::Closed(&[
    required("revision", Shape::Whole(SAFE_INTEGER)),
    required("changes", Shape::Patch(CHANGED)),
]);

#[derive(Deserialize)]
struct Change {
    revision: u64,
    changes: BTreeMap<String, Value>,
}

impl Preferences {
    /// Whether a changed value, or the default a null brings back, is one its bound allows. `auto` and no limit are not
    /// numbers, so no range speaks of them.
    fn allows(&self, defaults: &Value, field: &str, changed: &Value) -> bool {
        let value = if changed.is_null() {
            &defaults[field]
        } else {
            changed
        };
        let is_unlimited = field == "maxGasUsd" && value == "off";
        let bound = self.bounds.iter().find(|(name, _)| name.0 == field);
        match (bound.map(|(_, bound)| bound), value) {
            (Some(Bound::Options { options }), _) => {
                let shown = match value {
                    _ if is_unlimited => "null".to_owned(),
                    Value::String(text) => text.clone(),
                    other => other.to_string(),
                };
                options.0.iter().any(|option| option.0 == shown)
            }
            (Some(Bound::Range { min, max }), Value::String(text))
                if !is_unlimited && text != "auto" =>
            {
                let read = |text: &str| ratio::read(text).ok();
                read(text)
                    .zip(read(&min.0).zip(read(&max.0)))
                    .is_some_and(|(value, (min, max))| {
                        !ratio::less(&value, &min) && !ratio::less(&max, &value)
                    })
            }
            _ => true,
        }
    }
}

/// Changes some settings on the revision the caller read. The row keeps only what the user changed: a null takes the
/// field from it.
async fn change(
    state: &super::State,
    write: &mut Write,
    change: Change,
) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let preferences = &settings.preferences;
    let defaults =
        serde_json::to_value(&preferences.defaults).map_err(|_| ReadError::InvalidOutput)?;
    let is_refused = |field: &str| {
        let value = change.changes.get(field);
        value.is_some_and(|value| !preferences.allows(&defaults, field, value))
    };
    let refused: Vec<_> = CHANGED
        .iter()
        .filter(|field| is_refused(field.name))
        .map(|field| Issue {
            field: format!("body.changes.{}", field.name),
            code: "out_of_bounds",
            message: String::new(),
        })
        .collect();
    if !refused.is_empty() {
        let title = "A setting is outside its bounds";
        return Err(Problem::refused("out_of_bounds", title)
            .with_issues(refused)
            .into());
    }
    let stale = || {
        Problem::conflict(
            "stale_revision",
            "The settings changed since they were read",
        )
    };
    let stored: Option<Row> = write
        .first(&format!("{READ} FOR UPDATE"), Vec::new())
        .await?;
    let is_new = stored.is_none();
    let mut row = stored.unwrap_or_default();
    if row.revision.0 != change.revision {
        return Err(stale().into());
    }
    for (field, value) in change.changes {
        if value.is_null() {
            row.data.remove(&field);
        } else if field == "maxGasUsd" && value == "off" {
            row.data.insert(field, Value::Null);
        } else {
            row.data.insert(field, value);
        }
    }
    row.revision.0 += 1;
    let answer = document(preferences, &row)?;
    let sql = if is_new {
        "INSERT INTO settings.preferences (principal_id, data, schema_version, revision)
         VALUES (nullif(current_setting('app.principal_id', true), '')::uuid, $1::text::jsonb, 1, 1)
         ON CONFLICT (principal_id) DO NOTHING"
    } else {
        "UPDATE settings.preferences SET data = $1::text::jsonb, schema_version = 1, revision = revision + 1,
           updated_at = now() WHERE principal_id = nullif(current_setting('app.principal_id', true), '')::uuid"
    };
    let data = serde_json::to_string(&row.data).map_err(|_| ReadError::InvalidOutput)?;
    // Another first change can have made the row since it was looked for.
    if write.run(sql, vec![Param::Text(Some(data))]).await? == 0 {
        return Err(stale().into());
    }
    Ok(answer)
}

pub(super) async fn update(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("updateSettings", "patch /v1/me/settings", StatusCode::OK);
    write::answer(
        state,
        sent,
        route,
        |_, sent| body::take(sent, &CHANGE),
        change,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bound_its_setting_cannot_be_held_to_refuses_the_row() {
        let reads = |at: &str, value: Value| {
            let mut row = Preferences::defaults();
            row["bounds"][at] = value;
            Preferences::read(&row).is_some()
        };
        for (at, value, good) in [
            ("slippagePercent", json!({"min": "1", "max": "1"}), true),
            ("slippagePercent", json!({"min": "2", "max": "1"}), false),
            ("slippagePercent", json!({"min": "x", "max": "1"}), false),
            ("slippagePercent", json!({"options": ["auto", "1"]}), true),
            ("slippagePercent", json!({"options": ["1"]}), false),
            ("priority", json!({"min": "1", "max": "2"}), false),
            ("priority", json!({"options": ["standard", "warp"]}), false),
            ("deadlineSeconds", json!({"options": ["60"]}), true),
            ("deadlineSeconds", json!({"options": ["60", "61"]}), false),
            ("autoWrapNative", json!({"options": ["true"]}), false),
            ("autoWrapNative", json!({"min": "0", "max": "1"}), true),
            ("theme", json!({"options": ["dark"]}), false),
        ] {
            assert_eq!(reads(at, value.clone()), good, "{at} {value}");
        }
    }

    #[test]
    fn a_change_that_no_longer_fits_is_never_repaired() {
        let preferences = Preferences::read(&Preferences::defaults()).unwrap();
        let with = |field: &str, value: Value| preferences.with([(field.to_owned(), value)]);
        let changed = with("maxGasUsd", Value::Null).unwrap();
        assert!(changed.max_gas_usd.is_none() && changed.deadline_seconds == 60);
        assert!(with("gone", json!(1)).is_some(), "an old field is left out");
        assert!(with("deadlineSeconds", json!(45)).is_none());
        assert!(with("gasReserve", json!({"base": "1.5"})).is_none());
        assert!(with("explorers", json!({"dogechain": "x"})).is_none());
    }
}
