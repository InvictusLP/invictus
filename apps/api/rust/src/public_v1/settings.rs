//! The `system.settings` values this router reads. As the TypeScript loader does, a row that is missing or not valid
//! gives that key's default and is reported, and a refresh that cannot read the rows keeps the last good values.
use std::{
    collections::BTreeMap,
    sync::{Arc, PoisonError, RwLock, Weak},
    time::Duration,
};

use invictus_protocols::Int;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use super::{
    REQUEST_LIMIT, ReadError, Store,
    alerts::Alerts,
    me::Account,
    measurement::is_decimal,
    preferences::Preferences,
    ratio,
    store::{Statement, parse},
    summary::Portfolio,
    telegram::Telegram,
};

const REFRESH: Duration = Duration::from_secs(30);
const READ: &str = "SELECT key, value FROM system.settings WHERE key = ANY($1::text[])";

/// A value of `system.settings`: its default as stored, and the bounds the console's document has.
pub(super) trait Setting: DeserializeOwned {
    const KEY: &str;
    fn defaults() -> Value;
    /// The fields an older row may lack, with what they then are.
    fn optional() -> Value {
        json!({})
    }
    fn is_valid(&self) -> bool;

    fn read(stored: &Value) -> Option<Self> {
        let (Value::Object(mut fields), Value::Object(stored)) = (Self::optional(), stored) else {
            return None;
        };
        fields.extend(stored.clone());
        serde_json::from_value(Value::Object(fields))
            .ok()
            .filter(Self::is_valid)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Network {
    pub(super) stale_after_seconds: u64,
}

impl Setting for Network {
    const KEY: &str = "api.network";
    fn defaults() -> Value {
        json!({"staleAfterSeconds": 120})
    }
    fn is_valid(&self) -> bool {
        (1..=86_400).contains(&self.stale_after_seconds)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Market {
    pub(super) stale_after_seconds: u64,
    pub(super) security_stale_after_seconds: u64,
    pub(super) rates_stale_after_seconds: u64,
    pub(super) analytics_days: i64,
    pub(super) candle_places: usize,
    /// The most swaps one page of second candles or one range estimate reads.
    pub(super) seconds_max_swaps: usize,
    /// How many days of swaps are kept.
    pub(super) swap_days: i64,
    pub(super) depth_bin_ticks: i32,
    pub(super) depth_bins_each_side: i32,
    pub(super) depth_places: usize,
}

impl Setting for Market {
    const KEY: &str = "api.market";
    fn defaults() -> Value {
        json!({
            "staleAfterSeconds": 900, "analyticsDays": 30, "secondsMaxSwaps": 50_000, "swapDays": 30,
        })
    }
    fn optional() -> Value {
        json!({
            "securityStaleAfterSeconds": 1_209_600, "ratesStaleAfterSeconds": 7_200, "candlePlaces": 18,
            "depthBinTicks": 100, "depthBinsEachSide": 70, "depthPlaces": 18,
        })
    }
    fn is_valid(&self) -> bool {
        (1..=86_400).contains(&self.stale_after_seconds)
            && (1..=31_536_000).contains(&self.security_stale_after_seconds)
            && (1..=604_800).contains(&self.rates_stale_after_seconds)
            && (1..=90).contains(&self.analytics_days)
            && self.candle_places <= 30
            && (1_000..=1_000_000).contains(&self.seconds_max_swaps)
            && (1..=30).contains(&self.swap_days)
            && (1..=10_000).contains(&self.depth_bin_ticks)
            && (0..=99).contains(&self.depth_bins_each_side)
            && self.depth_places <= 30
    }
}

const CATEGORIES: [&str; 6] = ["pegged", "high", "mid", "low", "micro", "fresh"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Quote {
    /// The slippage `auto` stands for, in percent, by the token's category.
    pub(super) auto_slippage_percent: BTreeMap<String, String>,
    /// Read for its validity only: no quote has a network cost figure yet.
    swap_gas_units: BTreeMap<String, u32>,
}

impl Setting for Quote {
    const KEY: &str = "api.quote";
    fn defaults() -> Value {
        json!({"autoSlippagePercent": {
            "pegged": "0.1", "high": "0.5", "mid": "1", "low": "2", "micro": "5", "fresh": "5",
        }})
    }
    fn optional() -> Value {
        json!({"swapGasUnits": {}})
    }
    fn is_valid(&self) -> bool {
        // Between 0.01 and 50 percent, as a user's own setting.
        let bounded = |text: &String| {
            text.len() <= 80
                && is_decimal(text)
                && ratio::read(text).is_ok_and(|percent| {
                    &percent.numerator * 100_u32 >= percent.denominator
                        && percent.numerator <= &percent.denominator * Int::from(50)
                })
        };
        let slug = |part: &str| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        };
        self.auto_slippage_percent.len() == CATEGORIES.len()
            && CATEGORIES
                .iter()
                .all(|name| self.auto_slippage_percent.get(*name).is_some_and(bounded))
            && self.swap_gas_units.len() <= 256
            && self.swap_gas_units.iter().all(|(pair, units)| {
                pair.len() <= 128
                    && pair.split('/').count() == 3
                    && pair.split('/').all(slug)
                    && (21_000..=30_000_000).contains(units)
            })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cors {
    /// How long a browser may keep a preflight's answer. Read once, when the router is built.
    pub(super) max_age_seconds: u32,
}

impl Setting for Cors {
    const KEY: &str = "api.cors";
    fn defaults() -> Value {
        json!({"maxAgeSeconds": 600})
    }
    fn is_valid(&self) -> bool {
        self.max_age_seconds <= 86_400
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cache {
    pub(super) max_bytes: usize,
    /// Read for its validity only: this router does not compress.
    compress_min_bytes: u64,
    /// How many answers may be built at once; one more is refused.
    #[serde(default = "max_in_flight")]
    pub(super) max_in_flight: usize,
}

const fn max_in_flight() -> usize {
    1_024
}

impl Setting for Cache {
    const KEY: &str = "api.cache";
    fn defaults() -> Value {
        json!({"maxBytes": 64_000_000, "compressMinBytes": 1_024, "maxInFlight": max_in_flight()})
    }
    fn is_valid(&self) -> bool {
        const SAFE: u64 = super::input::SAFE_INTEGER.unsigned_abs();
        self.max_bytes >= 1_000_000
            && self.compress_min_bytes <= SAFE
            && (1..=10_000).contains(&self.max_in_flight)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bucket {
    per_minute: u32,
    burst: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Gate {
    // Read for their validity only: this router has no rate limit yet.
    public: Bucket,
    private: Bucket,
    read_cost: u32,
    write_cost: u32,
    costs: BTreeMap<String, u32>,
    /// A session unused for this long has ended.
    pub(super) session_idle_ms: i64,
    /// A session this old has ended, however much it is used.
    pub(super) session_absolute_ms: i64,
}

impl Setting for Gate {
    const KEY: &str = "api.gate";
    fn defaults() -> Value {
        json!({
            "public": {"perMinute": 120, "burst": 30}, "private": {"perMinute": 300, "burst": 60},
            "readCost": 1, "writeCost": 2,
            "costs": {
                "createSession": 10, "searchPools": 2, "quoteSwap": 5, "quoteZap": 5, "submitOperation": 10,
                "confirmOperation": 5,
            },
            "sessionIdleMs": 604_800_000, "sessionAbsoluteMs": 2_592_000_000_i64,
        })
    }
    fn is_valid(&self) -> bool {
        let bucket = |bucket: &Bucket| {
            (1..=100_000).contains(&bucket.per_minute) && (1..=10_000).contains(&bucket.burst)
        };
        let most = self.public.burst.min(self.private.burst).min(1_000);
        let life = 60_000..=super::input::SAFE_INTEGER;
        bucket(&self.public)
            && bucket(&self.private)
            && self
                .costs
                .values()
                .chain([&self.read_cost, &self.write_cost])
                .all(|cost| (1..=most).contains(cost))
            && life.contains(&self.session_idle_ms)
            && life.contains(&self.session_absolute_ms)
    }
}

/// How long the answer of a write is kept for a repeat of it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Idempotency {
    /// Read for its validity only: a claim here commits with its write, so none is left in flight.
    in_flight_seconds: i64,
    pub(super) retain_seconds: i64,
}

impl Setting for Idempotency {
    const KEY: &str = "api.idempotency";
    fn defaults() -> Value {
        json!({"inFlightSeconds": 60, "retainSeconds": 86_400})
    }
    fn is_valid(&self) -> bool {
        (5..=600).contains(&self.in_flight_seconds) && (60..=604_800).contains(&self.retain_seconds)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Runtime {
    /// How long a stopping process waits for the answers it has begun.
    pub(super) drain_timeout_ms: u32,
    /// The largest request body read.
    pub(super) max_body_bytes: usize,
}

impl Setting for Runtime {
    const KEY: &str = "api.runtime";
    fn defaults() -> Value {
        json!({"drainTimeoutMs": 25_000, "maxBodyBytes": 262_144})
    }
    fn is_valid(&self) -> bool {
        (1_000..=300_000).contains(&self.drain_timeout_ms)
            && (1_024..=1_048_576).contains(&self.max_body_bytes)
    }
}

pub(super) struct Values {
    #[cfg(feature = "public-runtime")]
    pub(super) live: super::live::Limits,
    #[cfg(feature = "public-runtime")]
    pub(super) attention: super::live::Attention,
    pub(super) runtime: Runtime,
    pub(super) idempotency: Idempotency,
    pub(super) alerts: Alerts,
    pub(super) telegram: Telegram,
    pub(super) account: Account,
    pub(super) preferences: Preferences,
    pub(super) portfolio: Portfolio,
    pub(super) gate: Gate,
    pub(super) network: Network,
    pub(super) market: Market,
    pub(super) quote: Quote,
    pub(super) cors: Cors,
    pub(super) cache: Cache,
}

impl Values {
    fn read(rows: &BTreeMap<String, Value>, report: &mut dyn FnMut(&str)) -> Self {
        fn one<T: Setting>(rows: &BTreeMap<String, Value>, report: &mut dyn FnMut(&str)) -> T {
            rows.get(T::KEY).and_then(T::read).unwrap_or_else(|| {
                report(T::KEY);
                T::read(&T::defaults()).expect("a default keeps its own bounds")
            })
        }
        Self {
            #[cfg(feature = "public-runtime")]
            live: one(rows, report),
            #[cfg(feature = "public-runtime")]
            attention: one(rows, report),
            runtime: one(rows, report),
            idempotency: one(rows, report),
            alerts: one(rows, report),
            telegram: one(rows, report),
            account: one(rows, report),
            preferences: one(rows, report),
            portfolio: one(rows, report),
            gate: one(rows, report),
            network: one(rows, report),
            market: one(rows, report),
            quote: one(rows, report),
            cors: one(rows, report),
            cache: one(rows, report),
        }
    }
}

/// The values now. A request takes them once, so one answer never mixes two revisions.
pub(super) struct Settings(RwLock<Arc<Values>>);

impl Default for Settings {
    fn default() -> Self {
        let values = Values::read(&BTreeMap::new(), &mut |_| {});
        Self(RwLock::new(Arc::new(values)))
    }
}

#[derive(Deserialize)]
struct Row {
    key: String,
    value: Value,
}

impl Settings {
    pub(super) fn now(&self) -> Arc<Values> {
        Arc::clone(&self.0.read().unwrap_or_else(PoisonError::into_inner))
    }

    async fn load(&self, store: &Store) -> Result<(), ReadError> {
        // Without a row every key is reported, so what is asked for is always what is read.
        let mut keys = Vec::new();
        Values::read(&BTreeMap::new(), &mut |key| keys.push(key.to_owned()));
        let params = vec![super::store::Param::Texts(keys)];
        let read = store.read([Statement::new(READ, params)]);
        let [rows] = tokio::time::timeout(REQUEST_LIMIT, read)
            .await
            .map_err(|_| ReadError::Unavailable)??;
        let rows = parse::<Row>(&rows)?;
        let rows = rows.into_iter().map(|row| (row.key, row.value)).collect();
        let values = Values::read(&rows, &mut |key| {
            eprintln!("invictus-api setting {key} is missing or not valid, its default is used");
        });
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(values);
        Ok(())
    }

    /// The stored values, read again every `REFRESH` for as long as something holds them. Without a first read there
    /// is no answer: a router never starts on defaults because the store was away.
    pub(super) async fn kept(store: Store) -> Result<Arc<Self>, ReadError> {
        let settings = Arc::new(Self::default());
        settings.load(&store).await?;
        tokio::spawn(refresh(Arc::downgrade(&settings), store));
        Ok(settings)
    }
}

async fn refresh(settings: Weak<Settings>, store: Store) {
    loop {
        tokio::time::sleep(REFRESH).await;
        let Some(settings) = settings.upgrade() else {
            return;
        };
        if settings.load(&store).await.is_err() {
            eprintln!("invictus-api settings could not be read again, the last values stay");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(rows: Value) -> (Values, Vec<String>) {
        let mut reported = Vec::new();
        let rows = serde_json::from_value(rows).unwrap();
        let values = Values::read(&rows, &mut |key| reported.push(key.to_owned()));
        (values, reported)
    }

    #[test]
    fn a_missing_row_gives_its_default_and_is_reported() {
        let (values, reported) = read(json!({"api.network": {"staleAfterSeconds": 5}}));
        assert_eq!(values.network.stale_after_seconds, 5);
        assert_eq!(values.market.stale_after_seconds, 900);
        assert_eq!(values.quote.auto_slippage_percent["micro"], "5");
        assert_eq!(
            reported,
            [
                #[cfg(feature = "public-runtime")]
                "api.live",
                #[cfg(feature = "public-runtime")]
                "api.attention",
                "api.runtime",
                "api.idempotency",
                "api.alerts",
                "api.telegram",
                "api.account",
                "api.preferences",
                "api.portfolio",
                "api.gate",
                "api.market",
                "api.quote",
                "api.cors",
                "api.cache"
            ]
        );
    }

    #[test]
    fn a_row_without_the_newer_fields_is_whole() {
        let row = json!({"staleAfterSeconds": 60, "analyticsDays": 7, "secondsMaxSwaps": 1_000, "swapDays": 3});
        let (values, reported) = read(json!({"api.market": row}));
        assert_eq!(
            (values.market.analytics_days, values.market.depth_places),
            (7, 18)
        );
        assert!(!reported.contains(&"api.market".to_owned()));
    }

    #[test]
    fn a_row_past_a_bound_or_with_an_unknown_field_is_refused_whole() {
        let market = |field: &str, value: Value| {
            let mut row = Market::defaults();
            row[field] = value;
            Market::read(&row).is_some()
        };
        for (field, good, bad) in [
            ("staleAfterSeconds", 86_400, 86_401),
            ("securityStaleAfterSeconds", 31_536_000, 0),
            ("ratesStaleAfterSeconds", 604_800, 604_801),
            ("analyticsDays", 90, 91),
            ("candlePlaces", 0, 31),
            ("secondsMaxSwaps", 1_000, 999),
            ("swapDays", 30, 31),
            ("depthBinTicks", 1, 0),
            ("depthBinsEachSide", 0, 100),
            ("depthPlaces", 30, -1),
        ] {
            assert!(market(field, good.into()), "{field} {good}");
            assert!(!market(field, bad.into()), "{field} {bad}");
        }
        assert!(!market("other", 1.into()));
        let quote = |percent: &str| {
            let mut row = Quote::defaults();
            row["autoSlippagePercent"]["mid"] = percent.into();
            Quote::read(&row).is_some()
        };
        assert!(quote("0.01") && quote("50"));
        assert!(!quote("0.009") && !quote("50.1") && !quote("-1") && !quote("x"));
        let gas = |pair: &str, units: u32| {
            let mut row = Quote::defaults();
            row["swapGasUnits"] = json!({ pair: units });
            Quote::read(&row).is_some()
        };
        assert!(gas("base/uniswap/v3", 21_000));
        assert!(!gas("base/uniswap", 21_000) && !gas("base/uniswap/v3", 20_999));
    }
}
