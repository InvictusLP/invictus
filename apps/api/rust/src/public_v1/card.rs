//! One pool as a row of the list shows it, from its stored card and window. Every figure is as old as its row and
//! `unavailable` with the stored reason when it is missing.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError, address,
    measurement::{Freshness, Measured, bounded_text, decimal, nonnegative_integer, unavailable},
};

/// The columns of `Card`, over the joins of `JOINS` and a window `w`.
pub(super) const COLUMNS: &str = "
  c.pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
  p.pool_model, encode(p.pool_ref, 'hex') AS pool_ref,
  (c.fee_ppb::numeric * 0.0000001)::text AS fee, c.spacing, v.family, encode(h.address, 'hex') AS hook,
  l.slug AS launchpad_slug, l.name AS launchpad_name, c.tags,
  extract(epoch FROM c.pool_created_at)::bigint AS pool_created_at,
  extract(epoch FROM c.token_created_at)::bigint AS token_created_at,
  c.price_usd::text AS price_usd, c.market_cap_usd::text AS market_cap_usd, c.fdv_usd::text AS fdv_usd,
  c.circulating_pct::text AS circulating_pct, c.tvl_usd::text AS tvl_usd,
  c.gaps, c.sources, extract(epoch FROM c.as_of)::bigint AS as_of,
  encode(bt.address, 'hex') AS base_address, bt.symbol AS base_symbol, bt.name AS base_name,
  bt.logo_url AS base_logo, bt.decimals AS base_decimals,
  encode(qt.address, 'hex') AS quote_address, qt.symbol AS quote_symbol, qt.name AS quote_name,
  qt.logo_url AS quote_logo, qt.decimals AS quote_decimals,
  w.price_change_pct::text AS price_change, w.volume_usd::text AS volume_usd, w.fees_usd::text AS fees_usd,
  w.fee_apr::text AS fee_apr, w.trend::text[] AS trend, floor(extract(epoch FROM w.as_of))::bigint AS window_as_of,
  extract(epoch FROM (w.sources->>'starts_at')::timestamptz)::bigint AS window_start,
  (div((w.tvl_usd - w.tvl_prev_usd) * 1000000, nullif(w.tvl_prev_usd, 0)) * 0.0001)::text AS tvl_change,
  (div((w.volume_usd - w.volume_prev_usd) * 1000000, nullif(w.volume_prev_usd, 0)) * 0.0001)::text AS volume_change,
  (div((w.fees_usd - w.fees_prev_usd) * 1000000, nullif(w.fees_prev_usd, 0)) * 0.0001)::text AS fees_change,
  (div((w.fee_apr - w.fee_apr_prev) * 1000000, nullif(w.fee_apr_prev, 0)) * 0.0001)::text AS apr_change";

pub(super) const JOINS: &str = "
  JOIN market.pools p ON p.pool_id = c.pool_id
  JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
  JOIN dex.deployments d ON d.deployment_id = p.deployment_id
  JOIN dex.variants v ON v.variant_id = c.variant_id
  JOIN dex.protocols pr ON pr.protocol_id = c.protocol_id
  JOIN asset.tokens bt ON bt.token_id = c.base_token_id
  JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
  LEFT JOIN dex.hooks h ON h.hook_id = p.hook_id
  LEFT JOIN asset.launchpads l ON l.launchpad_id = c.launchpad_id";

#[derive(Deserialize)]
pub(super) struct Card {
    pub(super) pool_id: i64,
    caip2: String,
    protocol: String,
    variant: String,
    deployment: String,
    pool_model: String,
    pool_ref: String,
    fee: Option<String>,
    spacing: Option<i64>,
    pub(super) family: String,
    hook: Option<String>,
    launchpad_slug: Option<String>,
    launchpad_name: Option<String>,
    tags: Vec<String>,
    pool_created_at: Option<i64>,
    token_created_at: Option<i64>,
    price_usd: Option<String>,
    market_cap_usd: Option<String>,
    fdv_usd: Option<String>,
    circulating_pct: Option<String>,
    tvl_usd: Option<String>,
    gaps: BTreeMap<String, String>,
    sources: Sources,
    pub(super) as_of: i64,
    base_address: Option<String>,
    base_symbol: Option<String>,
    base_name: Option<String>,
    base_logo: Option<String>,
    pub(super) base_decimals: Option<u8>,
    quote_address: Option<String>,
    quote_symbol: Option<String>,
    quote_name: Option<String>,
    quote_logo: Option<String>,
    pub(super) quote_decimals: Option<u8>,
    price_change: Option<String>,
    volume_usd: Option<String>,
    fees_usd: Option<String>,
    fee_apr: Option<String>,
    trend: Option<Vec<String>>,
    window_as_of: Option<i64>,
    window_start: Option<i64>,
    tvl_change: Option<String>,
    volume_change: Option<String>,
    fees_change: Option<String>,
    apr_change: Option<String>,
}

#[derive(Deserialize)]
struct Sources {
    exclusions: Option<String>,
    figures: Option<Value>,
    price_at: Option<i64>,
    supply_until: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stamp {
    source: String,
    observed_at: u64,
}

/// The stamps of the figures not read from chain data; a stored object that is not one names no source.
fn stamps(figures: Option<&Value>) -> BTreeMap<String, Stamp> {
    figures
        .and_then(|value| BTreeMap::<String, Stamp>::deserialize(value).ok())
        .filter(|stamps| {
            stamps.len() <= 64
                && stamps.iter().all(|(name, stamp)| {
                    bounded_text(name, 40).is_ok() && bounded_text(&stamp.source, 40).is_ok()
                })
        })
        .unwrap_or_default()
}

/// A token as every shape names it.
#[derive(Clone, Serialize)]
pub(super) struct TokenRef {
    pub(super) chain: &'static str,
    address: Option<String>,
    pub(super) symbol: String,
    name: String,
    logo: Option<String>,
    decimals: u8,
}

/// The stored parts of a token, before it is known whether they make a valid reference.
pub(super) struct StoredToken<'a> {
    pub(super) address: Option<&'a str>,
    pub(super) symbol: Option<&'a str>,
    pub(super) name: Option<&'a str>,
    pub(super) logo: Option<&'a str>,
    pub(super) decimals: Option<u8>,
}

impl StoredToken<'_> {
    /// `None` for a token without a symbol, a name or decimals: it has no valid reference and is never guessed.
    pub(super) fn wire(&self, chain: &'static str) -> Result<Option<TokenRef>, ReadError> {
        let (Some(symbol), Some(name), Some(decimals)) = (
            self.symbol.filter(|text| !text.is_empty()),
            self.name.filter(|text| !text.is_empty()),
            self.decimals,
        ) else {
            return Ok(None);
        };
        bounded_text(symbol, 64)?;
        bounded_text(name, 128)?;
        if decimals > 36 {
            return Err(ReadError::InvalidOutput);
        }
        let is_logo = |text: &&str| {
            text.len() == 64
                && text
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        };
        Ok(Some(TokenRef {
            chain,
            address: self
                .address
                .map(|hex| address::text(chain, hex))
                .transpose()?,
            symbol: symbol.to_owned(),
            name: name.to_owned(),
            logo: self.logo.filter(is_logo).map(str::to_owned),
            decimals,
        }))
    }
}

/// A stored figure read at `at`, absent with its reason.
pub(super) fn figure<T>(
    value: Option<T>,
    at: Option<i64>,
    reason: &str,
    fresh: Freshness,
) -> Result<Measured<T>, ReadError> {
    match (value, at) {
        (Some(value), Some(at)) => fresh.seen(value, at, false),
        _ => unavailable(reason),
    }
}

/// `figure` of exact decimal text.
pub(super) fn amount(
    value: Option<&str>,
    at: Option<i64>,
    reason: &str,
    fresh: Freshness,
) -> Result<Measured<String>, ReadError> {
    figure(value.map(decimal).transpose()?, at, reason, fresh)
}

/// A quote token's row of `asset.prices`, as the reads of one pool name its columns.
#[derive(Deserialize)]
pub(super) struct StoredPrice {
    quote_price: Option<String>,
    quote_price_state: Option<String>,
    quote_price_reason: Option<String>,
    quote_price_at: Option<i64>,
}

impl StoredPrice {
    pub(super) fn figure(&self, fresh: Freshness) -> Result<Measured<String>, ReadError> {
        price(
            self.quote_price.as_deref(),
            self.quote_price_at,
            self.quote_price_state.as_deref(),
            self.quote_price_reason.as_deref(),
            fresh,
        )
    }
}

/// A stored token price: `exact` while fresh, `stale` as stored or past the bound, else `unavailable` with its reason.
pub(super) fn price(
    price: Option<&str>,
    at: Option<i64>,
    state: Option<&str>,
    reason: Option<&str>,
    fresh: Freshness,
) -> Result<Measured<String>, ReadError> {
    match (price, at, state) {
        (Some(price), Some(at), Some(state @ ("exact" | "stale"))) => {
            fresh.seen(decimal(price)?, at, state == "stale")
        }
        (Some(_), Some(_), _) => unavailable("sources disagree"),
        _ => unavailable(reason.unwrap_or("no price yet")),
    }
}

pub(super) fn minute_window(
    row: &mut Value,
    start: Option<i64>,
    end: Option<i64>,
) -> Result<(), ReadError> {
    if let Some((start, end)) = start.zip(end) {
        if start % 60 != 0 || start > end {
            return Err(ReadError::InvalidOutput);
        }
        row["minuteWindow"] =
            json!({"startsAt": nonnegative_integer(start)?, "endsAt": nonnegative_integer(end)?});
    }
    Ok(())
}

impl Card {
    /// Whether the token's exclusions were reviewed, without which no circulating supply is stated.
    pub(super) const fn is_reviewed(&self) -> bool {
        self.sources.exclusions.is_some()
    }

    /// The row in the contract's shape, or `None` for a pool whose tokens lack a symbol, a name or decimals.
    pub(super) fn wire(&self, fresh: Freshness) -> Result<Option<Value>, ReadError> {
        let chain = super::chain_slug(&self.caip2)?;
        let base = StoredToken {
            address: self.base_address.as_deref(),
            symbol: self.base_symbol.as_deref(),
            name: self.base_name.as_deref(),
            logo: self.base_logo.as_deref(),
            decimals: self.base_decimals,
        };
        let quote = StoredToken {
            address: self.quote_address.as_deref(),
            symbol: self.quote_symbol.as_deref(),
            name: self.quote_name.as_deref(),
            logo: self.quote_logo.as_deref(),
            decimals: self.quote_decimals,
        };
        let (Some(base), Some(quote)) = (base.wire(chain)?, quote.wire(chain)?) else {
            return Ok(None);
        };
        bounded_text(&self.protocol, 32)?;
        bounded_text(&self.variant, 32)?;
        bounded_text(&self.deployment, 64)?;
        let kind = match self.pool_model.as_str() {
            "contract" => "address",
            "singleton" => "id",
            _ => "account",
        };
        if self.tags.len() > 4
            || !self
                .tags
                .iter()
                .all(|tag| super::facets::TAGS.contains(&tag.as_str()))
        {
            return Err(ReadError::InvalidOutput);
        }
        let as_of = Some(self.as_of);
        let card = |value: &Option<String>, name: &str, at| {
            let reason = self
                .gaps
                .get(name)
                .map_or("not computed yet", String::as_str);
            amount(value.as_deref(), at, reason, fresh)
        };
        let price_at = self.sources.price_at.or(as_of);
        let expired = self
            .sources
            .supply_until
            .is_some_and(|until| until <= fresh.now as i64);
        let fdv = match card(&self.fdv_usd, "fdv_usd", price_at)? {
            Measured::Exact { value, observed_at } if expired => {
                Measured::Stale { value, observed_at }
            }
            figure => figure,
        };
        let supply = |value: &Option<String>, name: &str| match self.sources.exclusions {
            Some(_) => card(value, name, as_of),
            None => unavailable("circulating supply is not reviewed yet"),
        };
        let window = |value: &Option<String>, reason: &str| {
            amount(value.as_deref(), self.window_as_of, reason, fresh)
        };
        let stored = "no figure for this timeframe";
        let earlier = "no earlier figure to compare";
        let created = |at: Option<i64>| {
            let at = at.map(nonnegative_integer).transpose()?;
            figure(at, as_of, "the creation time is not known", fresh)
        };
        let trend = match &self.trend {
            Some(prices) if prices.len() >= 2 => {
                if prices.len() > 64 {
                    return Err(ReadError::InvalidOutput);
                }
                let prices = prices
                    .iter()
                    .map(|price| decimal(price))
                    .collect::<Result<Vec<_>, _>>()?;
                figure(
                    Some(prices),
                    self.window_as_of,
                    "no price trend for this timeframe",
                    fresh,
                )?
            }
            _ => unavailable("no price trend for this timeframe")?,
        };
        let spacing = match (self.spacing, self.family.as_str()) {
            (Some(value), "tick") => json!({"kind": "tick-spacing", "value": value}),
            (Some(value), "bin") => json!({"kind": "bin-step", "value": value}),
            _ => Value::Null,
        };
        let launchpad = match (&self.launchpad_slug, &self.launchpad_name) {
            (Some(id), Some(name)) => {
                bounded_text(id, 32)?;
                bounded_text(name, 64)?;
                json!({"id": id, "name": name})
            }
            _ => Value::Null,
        };
        let hook = match &self.hook {
            Some(hook) => json!({"address": address::text(chain, hook)?}),
            None => Value::Null,
        };
        let method = if chain == "solana" {
            "spl-mint-supply"
        } else {
            "erc20-total-supply"
        };
        let mut row = json!({
            "identity": {
                "chain": chain,
                "protocol": self.protocol,
                "variant": self.variant,
                "deployment": self.deployment,
                "poolKey": {"kind": kind, "value": address::text(chain, &self.pool_ref)?},
            },
            "base": base,
            "quote": quote,
            "feePercent": amount(self.fee.as_deref(), as_of, "the fee is not stored", fresh)?,
            "spacing": spacing,
            "launchpad": launchpad,
            "hook": hook,
            "tags": self.tags,
            "createdAt": created(self.pool_created_at)?,
            "tokenCreatedAt": created(self.token_created_at)?,
            "priceUsd": card(&self.price_usd, "price_usd", price_at)?,
            "priceChangePercent": window(&self.price_change, stored)?,
            "marketCapUsd": supply(&self.market_cap_usd, "market_cap_usd")?,
            "marketCapChangePercent": unavailable::<String>("not stored")?,
            "fdvUsd": fdv,
            "circulatingPercent": supply(&self.circulating_pct, "circulating_pct")?,
            "tvlUsd": card(&self.tvl_usd, "tvl_usd", as_of)?,
            "tvlChangePercent": window(&self.tvl_change, earlier)?,
            "volumeUsd": window(&self.volume_usd, stored)?,
            "volumeChangePercent": window(&self.volume_change, earlier)?,
            "feesUsd": window(&self.fees_usd, stored)?,
            "feesChangePercent": window(&self.fees_change, earlier)?,
            "feeAprPercent": window(&self.fee_apr, stored)?,
            "feeAprChangePercent": window(&self.apr_change, earlier)?,
            "trend": trend,
            "sources": {
                "supply": {"method": method, "exclusions": self.sources.exclusions},
                "figures": stamps(self.sources.figures.as_ref()),
            },
        });
        minute_window(&mut row, self.window_start, self.window_as_of)?;
        Ok(Some(row))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_figure_source_that_is_not_one_names_no_source() {
        let good = json!({"tvl_usd": {"source": "geckoterminal", "observedAt": 5}});
        assert_eq!(stamps(Some(&good)).len(), 1);
        for bad in [
            json!({"tvl_usd": {"source": "", "observedAt": 5}}),
            json!({"tvl_usd": {"source": "x", "observedAt": -5}}),
            json!({"tvl_usd": {"source": "x", "observedAt": 5, "extra": 1}}),
            json!("text"),
        ] {
            assert!(stamps(Some(&bad)).is_empty(), "{bad}");
        }
        assert!(stamps(None).is_empty());
    }
}
