//! Provider-owned fields only. Percentages stay decimal all the way to SQL.
use super::*;
mod pass;
use invictus_protocols::Int;
pub use pass::Pass;
use serde_json::{Value, json, value::RawValue};
use std::collections::BTreeMap;

const SHAPE: &str = "answer has an unexpected shape";
const SOLANA: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const CHAINS: [&str; 7] = [
    SOLANA,
    "eip155:1",
    "eip155:8453",
    "eip155:4663",
    "eip155:56",
    "eip155:5042",
    "eip155:999",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    GoPlus,
    Honeypot,
    Gecko,
    Pool,
}
impl Source {
    fn name(self) -> &'static str {
        match self {
            Self::GoPlus => "goplus",
            Self::Honeypot => "honeypot",
            _ => "geckoterminal",
        }
    }
    fn chains(self) -> Vec<&'static str> {
        CHAINS
            .into_iter()
            .filter(|c| match self {
                Self::GoPlus => *c != "eip155:999",
                Self::Honeypot => simulated(c),
                _ => true,
            })
            .collect()
    }
    fn after(self) -> Value {
        let mut result = json!({});
        if self == Self::Gecko {
            for chain in Self::GoPlus.chains() {
                result[chain] = json!("goplus");
            }
        }
        result
    }
}
fn simulated(c: &str) -> bool {
    matches!(c, "eip155:1" | "eip155:56" | "eip155:8453")
}

struct Target {
    source: Source,
    chain: String,
    id: String,
    attempts: i32,
    address: String,
}

impl Target {
    pub fn new(
        source: Source,
        chain: String,
        id: String,
        attempts: i32,
        bytes: Vec<u8>,
    ) -> Result<Self, Error> {
        if !source.chains().contains(&chain.as_str())
            || !(0..=i32::from(i16::MAX)).contains(&attempts)
        {
            return Err(Error::InvalidConfig);
        }
        let address = match (chain.as_str(), bytes.len()) {
            (SOLANA, 32) => bs58::encode(bytes).into_string(),
            (SOLANA, _) => return Err(Error::InvalidConfig),
            (_, 20 | 32) => alloy_primitives::hex::encode_prefixed(bytes),
            _ => return Err(Error::InvalidConfig),
        };
        Ok(Self {
            source,
            chain,
            id,
            attempts,
            address,
        })
    }
    pub fn url(&self) -> Result<String, Error> {
        let addr = &self.address;
        let id = self.chain.split_once(':').ok_or(Error::InvalidConfig)?.1;
        match self.source {
            Source::GoPlus => {
                let path = if self.chain == SOLANA {
                    "solana/token_security".to_owned()
                } else {
                    format!("token_security/{id}")
                };
                Ok(format!(
                    "https://api.gopluslabs.io/api/v1/{path}?contract_addresses={addr}"
                ))
            }
            Source::Honeypot => Ok(format!(
                "https://api.honeypot.is/v2/IsHoneypot?address={addr}&chainID={id}"
            )),
            Source::Gecko | Source::Pool => {
                let network = match self.chain.as_str() {
                    SOLANA => "solana",
                    "eip155:1" => "eth",
                    "eip155:8453" => "base",
                    "eip155:56" => "bsc",
                    "eip155:4663" => "robinhood",
                    "eip155:5042" => "arc",
                    "eip155:999" => "hyperevm",
                    _ => return Err(Error::InvalidConfig),
                };
                let path = if self.source == Source::Pool {
                    format!("pools/{addr}")
                } else {
                    format!("tokens/{addr}/info")
                };
                Ok(format!(
                    "https://api.geckoterminal.com/api/v2/networks/{network}/{path}"
                ))
            }
        }
    }

    pub fn response(&self, status: u16, body: &[u8]) -> Result<Value, String> {
        match status {
            429 | 503 => return Err("rate limited".into()),
            200..=299 => {}
            _ => return Err(format!("status {status}")),
        }
        let raw: &RawValue = serde_json::from_slice(body).map_err(|_| "answer is not JSON")?;
        match self.source {
            Source::GoPlus => go(self, raw),
            Source::Honeypot => simulation(raw),
            Source::Gecko | Source::Pool => gecko(self, raw),
        }
        .ok_or(SHAPE)?
        .map_err(str::to_owned)
    }
}

type Reading = Option<Result<Value, &'static str>>;
type Object<'a> = BTreeMap<String, &'a RawValue>;
fn object(raw: &RawValue) -> Option<Object<'_>> {
    serde_json::from_str(raw.get()).ok()
}

#[derive(Default)]
struct Risk {
    checks: Vec<Value>,
    holders: Option<u64>,
    top: Option<String>,
    buy: Option<u32>,
    sell: Option<u32>,
}
impl Risk {
    fn check(&mut self, key: &str, set: bool, risk: &str) {
        self.checks
            .push(json!({"check":key,"risk":if set{risk}else{"none"}}));
    }
    fn row(self) -> Value {
        let verdict = if self.checks.iter().any(|c| c["risk"] == "danger") {
            "blocked"
        } else if self.checks.iter().any(|c| c["risk"] == "caution") {
            "warn"
        } else if self.checks.is_empty() {
            "unknown"
        } else {
            "ok"
        };
        let mut findings = json!({"checks":self.checks});
        if let Some(count) = self.holders {
            findings["holders"] = json!(count)
        }
        if let Some(top) = self.top {
            findings["topHoldersPercent"] = json!(top)
        }
        json!({"verdict":verdict,"buyTaxBps":self.buy,"sellTaxBps":self.sell,"findings":findings})
    }
}

fn decimal(text: &str) -> Option<(&str, &str)> {
    let (whole, frac) = text.split_once('.').unwrap_or((text, ""));
    if whole.is_empty()
        || text.ends_with('.')
        || text.len() > 80
        || !whole
            .bytes()
            .chain(frac.bytes())
            .all(|c| c.is_ascii_digit())
    {
        return None;
    }
    Some((whole, frac))
}

// GoPlus fractions: add before flooring to six decimal places of percent.
fn fraction(text: &str) -> Option<Int> {
    let (whole, frac) = decimal(text)?;
    format!("{whole}{frac:0<80}").parse().ok()
}
fn percent(units: Int) -> String {
    let n = units / Int::from(10).pow(72);
    format!("{}.{:06}", &n / 1_000_000u32, &n % 1_000_000u32)
}
fn bps(millionths: u32) -> u32 {
    millionths.div_ceil(10_000).min(10_000)
}
fn tax(text: &str) -> Option<u32> {
    let units = fraction(text)? / Int::from(10).pow(72);
    Some(bps(u32::try_from(units.min(Int::from(100_000_000))).ok()?))
}

// Numeric percentages are rounded to six places, using the original JSON digits.
fn numeric(raw: &RawValue) -> Option<u32> {
    let s = raw.get();
    let (base, exp) = match s.split_once(['e', 'E']) {
        Some((b, e)) => (b, e.parse::<i32>().ok()?),
        None => (s, 0),
    };
    if !(-400..=400).contains(&exp) {
        return None;
    }
    let (a, b) = decimal(base)?;
    let n = format!("{a}{b}").parse::<Int>().ok()?;
    let scale = b.len() as i32 - exp;
    let divisor = Int::from(10).pow(scale.max(0) as u32);
    let numerator = n * Int::from(10).pow((-scale).max(0) as u32);
    if numerator > &divisor * 100u32 {
        return None;
    }
    ((numerator * 1_000_000u32 + &divisor / 2u32) / divisor)
        .try_into()
        .ok()
}

fn pct(raw: &RawValue) -> Option<String> {
    if raw.get().starts_with('"') {
        let text: String = serde_json::from_str(raw.get()).ok()?;
        let (a, b) = decimal(&text)?;
        if a.len() > 3 || b.len() > 12 {
            return None;
        }
        return Some(text);
    }
    let n = numeric(raw)?;
    Some(format!("{}.{:06}", n / 1_000_000, n % 1_000_000))
}

fn simulation(raw: &RawValue) -> Reading {
    let data = object(raw)?;
    let success = serde_json::from_str::<bool>(data.get("simulationSuccess")?.get()).ok()?;
    let mut risk = Risk::default();
    if let Some(result) = data.get("simulationResult") {
        let fields = object(result)?;
        risk.buy = Some(bps(numeric(fields.get("buyTax")?)?));
        risk.sell = Some(bps(numeric(fields.get("sellTax")?)?));
    }
    if let Some(result) = data.get("honeypotResult") {
        let hit = serde_json::from_str::<bool>(object(result)?.get("isHoneypot")?.get()).ok()?;
        risk.check("honeypot", hit, "danger");
        if success {
            return Some(Ok(risk.row()));
        }
    }
    Some(Err("simulation did not complete"))
}

fn gecko(target: &Target, raw: &RawValue) -> Reading {
    let a = object(object(object(raw)?.get("data")?)?.get("attributes")?)?;
    if target.source == Source::Pool {
        let lock = a.get("locked_liquidity_percentage")?;
        if lock.get() == "null" {
            return Some(Err("provider reports no lock figure for the pool"));
        }
        return Some(Ok(json!({"lockedLiquidityPct":pct(lock)?,"findings":{}})));
    }
    let mut risk = Risk::default();
    if let Some(holders) = a.get("holders") {
        let h = object(holders)?;
        let count = h.get("count")?;
        if count.get() != "null" {
            risk.holders = Some(
                count
                    .get()
                    .parse::<u64>()
                    .ok()
                    .filter(|n| *n <= 9_007_199_254_740_991)?,
            );
        }
        let d = h.get("distribution_percentage")?;
        if d.get() != "null" {
            let top = *object(d)?.get("top_10")?;
            if top.get() != "null" {
                risk.top = Some(pct(top)?)
            }
        }
    }
    let hit = match a.get("is_honeypot").map(|v| v.get()) {
        None | Some("\"unknown\"") => None,
        Some("true") => Some(true),
        Some("false") => Some(false),
        _ => return None,
    };
    if hit.is_none() && risk.holders.is_none() && risk.top.is_none() {
        return Some(Err("provider has no figure for the token"));
    }
    if let Some(hit) = hit
        && !simulated(&target.chain)
    {
        risk.check("honeypot", hit, "danger")
    }
    Some(Ok(risk.row()))
}

fn bounded(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| s.encode_utf16().count() <= 80)
}
fn go(target: &Target, raw: &RawValue) -> Reading {
    let v: Value = serde_json::from_str(raw.get()).ok()?;
    if !v["code"].is_number() || v["message"].as_str()?.encode_utf16().count() > 200 {
        return None;
    }
    let mut found = None;
    let entries = v.get("result")?;
    if !entries.is_null() {
        for (addr, entry) in entries.as_object()? {
            if addr.encode_utf16().count() > 100 {
                return None;
            }
            let risk = go_entry(entry, target)?;
            if addr == &target.address {
                found = Some(risk)
            }
        }
    }
    Some(
        found
            .map(Risk::row)
            .ok_or("token not known to the provider"),
    )
}

fn go_entry(v: &Value, target: &Target) -> Option<Risk> {
    v.as_object()?;
    let mut risk = Risk::default();
    if let Some(count) = v.get("holder_count") {
        let t = bounded(count)?;
        if (1..=12).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit()) {
            risk.holders = t.parse().ok()
        }
    }
    if let Some(list) = v.get("holders") {
        let holders = list.as_array().filter(|a| a.len() <= 100)?;
        let parts = holders
            .iter()
            .map(|h| bounded(&h["percent"]))
            .collect::<Option<Vec<_>>>()?;
        if !parts.is_empty()
            && let Some(nums) = parts
                .into_iter()
                .take(10)
                .map(fraction)
                .collect::<Option<Vec<_>>>()
        {
            risk.top = Some(percent(nums.into_iter().sum()));
        }
    }
    if target.chain == SOLANA {
        for (field, check, severity) in [
            ("mintable", "mintable", "danger"),
            ("freezable", "freezable", "danger"),
            ("metadata_mutable", "metadata-mutable", "caution"),
            (
                "balance_mutable_authority",
                "owner-can-change-balance",
                "danger",
            ),
        ] {
            if let Some(a) = v.get(field) {
                let status = a["status"].as_str()?;
                if !matches!(status, "0" | "1") {
                    return None;
                }
                risk.check(check, status == "1", severity)
            }
        }
        if let Some(fee) = v.get("transfer_fee") {
            risk.check("transfer-fee", !fee.as_object()?.is_empty(), "caution")
        }
        if let Some(hook) = v.get("transfer_hook") {
            risk.check("transfer-hook", !hook.as_array()?.is_empty(), "caution")
        }
        return Some(risk);
    }
    let flag = |field: &str| match v.get(field) {
        None => Some(None),
        Some(value) => match value.as_str()? {
            "0" => Some(Some(false)),
            "1" => Some(Some(true)),
            "" => Some(None),
            _ => None,
        },
    };
    let honey = flag("is_honeypot")?;
    let cannot = flag("cannot_buy")?;
    let buy = v.get("buy_tax").map_or(Some(""), bounded)?;
    let sell = v.get("sell_tax").map_or(Some(""), bounded)?;
    if !simulated(&target.chain) {
        let blocked = if honey == Some(true) || cannot == Some(true) {
            Some(true)
        } else if v.get("is_honeypot").is_some() {
            honey
        } else {
            cannot
        };
        if let Some(hit) = blocked {
            risk.check("honeypot", hit, "danger")
        }
        risk.buy = tax(buy);
        risk.sell = tax(sell);
    }
    for (field, check, severity) in [
        ("is_open_source", "open-source", "caution"),
        ("is_proxy", "proxy", "caution"),
        ("is_mintable", "mintable", "caution"),
        ("owner_change_balance", "owner-can-change-balance", "danger"),
        ("hidden_owner", "hidden-owner", "danger"),
        ("is_blacklisted", "blacklist", "caution"),
        ("transfer_pausable", "transfer-pausable", "caution"),
    ] {
        if let Some(value) = flag(field)? {
            risk.check(check, value != (field == "is_open_source"), severity)
        }
    }
    Some(risk)
}
