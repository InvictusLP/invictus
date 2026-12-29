//! `GET /v1/me/settings`: the account's settings with the defaults filled in, their bounds and the revision a change is
//! made on. The row holds only what the user changed.
use std::collections::BTreeMap;

use axum::{extract::State, http::HeaderMap, response::Response};
use serde::{Deserialize, Deserializer, Serialize, de::Error};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    document::{Chain, Currency, Decimal, List, Map, Slippage, Text, Units, Whole, nullable},
    ratio,
    settings::Setting,
    store::{Statement, parse},
    unix_seconds,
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

#[derive(Deserialize)]
struct Row {
    data: BTreeMap<String, Value>,
    revision: Whole,
}

async fn read(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let statement = Statement::new(READ, Vec::new());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let (data, revision) = match parse::<Row>(&rows)?.pop() {
        Some(row) => (row.data, json!(row.revision)),
        None => (BTreeMap::new(), json!(0)),
    };
    let settings = state.settings.now();
    let preferences = &settings.preferences;
    Ok(json!({
        "settings": preferences.with(data).ok_or(ReadError::Unstated)?,
        "defaults": preferences.defaults,
        "bounds": preferences.bounds,
        "revision": revision,
        "asOf": unix_seconds()?,
    }))
}

pub(super) async fn handle(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getSettings", || Ok(()), read).await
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
