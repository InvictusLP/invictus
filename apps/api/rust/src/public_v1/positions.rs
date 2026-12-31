//! `GET /v1/me/positions`: the account's open positions from the worker's stored valuation, the largest deposit first.
//! What the ledger and the pool state do not hold yet (APR, liquidity bars) is unavailable, never zero.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use invictus_protocols::{Int, Ratio, tick::tick_to_price};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    http::Problem,
    input::Input,
    measurement::{Freshness, Measured, unavailable},
    ratio,
    results::{POSITION, POSITION_JOINS, Position, found, named, pools, stored},
    store::{Param, Statement, parse},
    unix_seconds, wallets,
};

const USD_PLACES: usize = 6;

struct Query {
    id: Option<String>,
    limit: Option<i64>,
    cursor: Option<String>,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let limit = input.whole("limit", 1, 100);
    let cursor = input.text("cursor", 1, 64, None);
    input.finish()?;
    Ok(Query {
        id: None,
        limit,
        cursor,
    })
}

fn bad_cursor() -> Problem {
    Problem::refused("invalid_cursor", "Invalid cursor")
}

/// The wallet `w` a holding `h` is shown under: its own, or the one its address was added again as. None once removed.
pub(super) const HOLDING_WALLET: &str = include_str!("position_wallet.sql");

/// The positions the check of the same read left out, kept for the rest of its transaction.
const WITHHELD: &str = "(SELECT current_setting('app.withheld')::bigint[])";

/// How many open positions in `scope` cannot be confirmed yet: their stored rows are missing or contradict each other.
#[derive(Deserialize)]
pub(super) struct Check {
    /// Two rows may be one position or two, so not even a count is sure.
    ambiguous: bool,
    pending: u64,
}

impl Check {
    pub(super) fn of(scope: &str, params: Vec<Param>) -> Statement {
        let check = format!(
            include_str!("position_check.sql"),
            scope = scope,
            wallet = HOLDING_WALLET
        );
        let sql = format!(
            "SELECT ambiguous, pending, set_config('app.withheld', withheld::text, true) IS NOT NULL AS is_kept
             FROM ({check}) checked"
        );
        Statement::new(sql, params)
    }

    pub(super) fn pending(rows: &[String]) -> Result<u64, ReadError> {
        let check: Self = parse(rows)?.pop().ok_or(ReadError::InvalidOutput)?;
        if check.ambiguous {
            return Err(ReadError::Unavailable);
        }
        Ok(check.pending)
    }
}

/// The holding a cursor names: the 16 bytes of its id. The bits past them in the last character are not read.
fn holding(cursor: &str) -> Option<String> {
    let kept = cursor.get(..21).filter(|_| cursor.len() == 22)?;
    let is_text = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    let last = cursor.bytes().last().filter(|b| is_text(*b))?;
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let value = alphabet.iter().position(|b| *b == last)? & 0b11_0000;
    let whole = format!("{kept}{}", char::from(alphabet[value]));
    let bytes = URL_SAFE_NO_PAD.decode(whole).ok()?;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Some(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// The cursor of the page after a holding; its deposit is read back from it.
fn cursor(id: &str) -> Result<String, ReadError> {
    let hex = id.replace('-', "");
    let bytes = super::address::bytes(&hex)
        .filter(|bytes| bytes.len() == 16)
        .ok_or(ReadError::InvalidOutput)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The open holdings that are confirmed after the one `$1` names, unvalued deposits last. One position is checked apart.
fn open(one: bool) -> String {
    let from = "(SELECT capital_usd FROM portfolio.holdings WHERE id = $1::text::uuid AND status = 'open')";
    let filter = if one {
        format!("AND {} LIMIT 1", super::replay::MATCH_POSITION)
    } else {
        format!("AND h.position_id <> ALL ({WITHHELD}::bigint[])
  AND ($1::text IS NULL OR CASE WHEN {from} IS NULL
    THEN h.capital_usd IS NULL AND h.id > $1::text::uuid
    ELSE h.capital_usd IS NULL OR h.capital_usd < {from} OR (h.capital_usd = {from} AND h.id > $1::text::uuid) END)
ORDER BY h.capital_usd DESC NULLS LAST, h.id LIMIT $2::bigint")
    };
    format!(
        "SELECT h.id, extract(epoch FROM h.opened_at)::bigint AS opened, h.capital_usd::text AS capital, {POSITION},
  pos.range_lower, pos.range_upper, va.amount0::text AS amount0, va.amount1::text AS amount1, va.pool_tick, va.in_range,
  va.value_usd::text AS value, va.value_state, extract(epoch FROM va.as_of)::bigint AS valued_at,
  c.base_token_id = p.token0_id AS base_is_0, t0.decimals AS d0, t1.decimals AS d1,
  pr0.price_usd::text AS p0, pr0.state AS s0, extract(epoch FROM pr0.observed_at)::bigint AS at0,
  pr1.price_usd::text AS p1, pr1.state AS s1, extract(epoch FROM pr1.observed_at)::bigint AS at1,
  pos.state#>>'{{unclaimed,amounts,0}}' AS unclaimed0, pos.state#>>'{{unclaimed,amounts,1}}' AS unclaimed1,
  (pos.state#>>'{{unclaimed,at}}')::bigint AS unclaimed_at, w.vm, encode(w.address, 'hex') AS wallet, w.label
FROM portfolio.holdings h {POSITION_JOINS}
JOIN portfolio.valuations va ON va.holding_id = h.id
JOIN market.pool_cards c ON c.pool_id = p.pool_id
{HOLDING_WALLET}
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
LEFT JOIN asset.prices pr0 ON pr0.token_id = p.token0_id
LEFT JOIN asset.prices pr1 ON pr1.token_id = p.token1_id
WHERE h.status = 'open' {filter}"
    )
}

#[derive(Deserialize)]
struct Row {
    id: String,
    opened: u64,
    capital: Option<String>,
    #[serde(flatten)]
    position: Position,
    range_lower: i32,
    range_upper: i32,
    amount0: String,
    amount1: String,
    pool_tick: i32,
    in_range: bool,
    value: Option<String>,
    value_state: String,
    valued_at: i64,
    base_is_0: bool,
    d0: Option<u8>,
    d1: Option<u8>,
    p0: Option<String>,
    s0: Option<String>,
    at0: Option<i64>,
    p1: Option<String>,
    s1: Option<String>,
    at1: Option<i64>,
    unclaimed0: Option<String>,
    unclaimed1: Option<String>,
    unclaimed_at: Option<i64>,
    vm: String,
    wallet: String,
    label: Option<String>,
}

/// A stored token price that can be used, with the state it was stored in.
struct Price {
    ratio: Ratio,
    is_stale: bool,
    at: i64,
}

fn price(
    price: Option<&str>,
    state: Option<&str>,
    at: Option<i64>,
) -> Result<Option<Price>, ReadError> {
    let (Some(price), Some(state @ ("exact" | "stale")), Some(at)) = (price, state, at) else {
        return Ok(None);
    };
    Ok(Some(Price {
        ratio: ratio::read(price)?,
        is_stale: state == "stale",
        at,
    }))
}

/// How a page of positions is shown.
#[derive(Clone, Copy)]
struct View {
    fresh: Freshness,
    near_edge_percent: i64,
    places: usize,
}

impl Row {
    fn state(&self, near_edge_percent: i64) -> &'static str {
        let [low, high, tick] = [self.range_lower, self.range_upper, self.pool_tick].map(i64::from);
        if !self.in_range {
            "out-of-range"
        } else if (tick - low).min(high - tick) * 100 <= (high - low) * near_edge_percent {
            "near-edge"
        } else {
            "in-range"
        }
    }

    /// One end of the range in USD per base token: token1 per token0 at its tick, turned over when the base is token1.
    fn end(
        &self,
        tick: i32,
        quote: Option<&Price>,
        view: View,
    ) -> Result<Measured<String>, ReadError> {
        let (Some(d0), Some(d1)) = (self.d0, self.d1) else {
            return unavailable("the token decimals are not stored");
        };
        let Some(quote) = quote else {
            return unavailable("the quote token has no usable price");
        };
        let in_quote = tick_to_price(tick, d0, d1).map_err(|_| ReadError::InvalidOutput)?;
        let per_base = if self.base_is_0 {
            in_quote
        } else {
            ratio::inverse(&in_quote)?
        };
        let value = ratio::trimmed(&ratio::multiply(&per_base, &quote.ratio), view.places)?;
        view.fresh.seen(value, quote.at, quote.is_stale)
    }

    /// The value against the deposit.
    fn change(&self, value: Option<&str>, view: View) -> Result<Measured<String>, ReadError> {
        let (Some(value), Some(capital)) = (value, self.capital.as_deref()) else {
            return unavailable("the value or the deposit is not valued");
        };
        let (value, capital) = (ratio::read(value)?, ratio::read(capital)?);
        if ratio::is_zero(&capital) {
            return unavailable("no capital to compare to");
        }
        let change = ratio::percent(
            value.numerator * &capital.denominator - &capital.numerator * &value.denominator,
            capital.numerator * value.denominator,
        )?;
        let is_stale = self.value_state == "stale";
        view.fresh
            .seen(ratio::trimmed(&change, 4)?, self.valued_at, is_stale)
    }

    /// The fees and withdrawn tokens not collected yet: in USD, then in base units.
    fn unclaimed(
        &self,
        prices: [Option<&Price>; 2],
        view: View,
    ) -> Result<(Measured<String>, Measured<Value>), ReadError> {
        let (Some(first), Some(second), Some(at)) =
            (&self.unclaimed0, &self.unclaimed1, self.unclaimed_at)
        else {
            let reason = "unclaimed fees are not read yet";
            return Ok((unavailable(reason)?, unavailable(reason)?));
        };
        let (base, quote) = if self.base_is_0 {
            (first, second)
        } else {
            (second, first)
        };
        let amounts = view
            .fresh
            .seen(json!({"base": base, "quote": quote}), at, false)?;
        let mut total = ratio::read("0")?;
        let (mut oldest, mut is_stale) = (at, false);
        for (amount, price, decimals) in [(first, prices[0], self.d0), (second, prices[1], self.d1)]
        {
            let amount = ratio::units(amount)?;
            if amount == Int::ZERO {
                continue;
            }
            let (Some(price), Some(decimals)) = (price, decimals) else {
                return Ok((
                    unavailable("an unclaimed token has no usable price")?,
                    amounts,
                ));
            };
            let worth = ratio::multiply(&ratio::tokens(&amount, decimals)?, &price.ratio);
            total = ratio::add(&total, &worth);
            oldest = oldest.min(price.at);
            is_stale |= price.is_stale;
        }
        let usd = ratio::trimmed(&total, USD_PLACES)?;
        Ok((view.fresh.seen(usd, oldest, is_stale)?, amounts))
    }

    fn wire(&self, pool: &Value, view: View) -> Result<Value, ReadError> {
        let first = price(self.p0.as_deref(), self.s0.as_deref(), self.at0)?;
        let second = price(self.p1.as_deref(), self.s1.as_deref(), self.at1)?;
        let (unclaimed_usd, unclaimed) = self.unclaimed([first.as_ref(), second.as_ref()], view)?;
        let is_0 = self.base_is_0;
        let (base, quote) = if is_0 {
            (first, second)
        } else {
            (second, first)
        };
        let (low, high) = if is_0 {
            (self.range_lower, self.range_upper)
        } else {
            (self.range_upper, self.range_lower)
        };
        let (base_amount, quote_amount) = if is_0 {
            (&self.amount0, &self.amount1)
        } else {
            (&self.amount1, &self.amount0)
        };
        let value = self.value.as_deref().map(ratio::read).transpose()?;
        let value = value
            .map(|value| ratio::trimmed(&value, USD_PLACES))
            .transpose()?;
        let change = self.change(value.as_deref(), view)?;
        let is_stale = self.value_state == "stale";
        Ok(json!({
            "id": self.position.id()?,
            "pool": pool,
            "wallet": wallets::name(self.label.as_deref(), &self.vm, &self.wallet)?,
            "openedAt": self.opened,
            "state": self.state(view.near_edge_percent),
            "price": match &base {
                None => unavailable("the base token has no usable price")?,
                Some(base) => {
                    let value = ratio::trimmed(&base.ratio, view.places)?;
                    view.fresh.seen(value, base.at, base.is_stale)?
                }
            },
            "rangeLow": self.end(low, quote.as_ref(), view)?,
            "rangeHigh": self.end(high, quote.as_ref(), view)?,
            "valueUsd": match value {
                None => unavailable("a token the position holds has no usable price")?,
                Some(value) => view.fresh.seen(value, self.valued_at, is_stale)?,
            },
            "changePercent": change,
            "depositUsd": stored(self.capital.as_deref(), self.opened, "the deposit is not valued yet")?,
            "amounts": {"base": base_amount, "quote": quote_amount},
            "unclaimedUsd": unclaimed_usd,
            "unclaimed": unclaimed,
            "aprPercent": unavailable::<String>("the position has no fee history yet")?,
            "liquidity": {"grid": "ticks", "strategy": null, "bars": []},
        }))
    }
}

async fn read(state: super::State, caller: Caller, query: Query) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let settings = state.settings.now();
    let page = &settings.portfolio.positions_page;
    let limit = query.limit.unwrap_or(page.default);
    if limit > page.max {
        let title = format!("At most {} positions to a page", page.max);
        return Err(Problem::refused("out_of_bounds", title).into());
    }
    let after = query
        .cursor
        .map(|text| holding(&text).ok_or_else(bad_cursor))
        .transpose()?;
    let after = Param::Text(after);
    let missing = || Problem::not_found("No such position");
    let params = match &query.id {
        Some(id) => super::replay::parameters(id).ok_or_else(missing)?,
        None => vec![after.clone(), Param::Integer(limit + 1)],
    };
    let sql = open(query.id.is_some());
    // A holding that is not the account's, or is closed, is no cursor.
    let known = "SELECT 1 AS n WHERE $1::text IS NULL
      OR EXISTS (SELECT 1 FROM portfolio.holdings WHERE id = $1::text::uuid AND status = 'open')";
    let statements = [
        Statement::new(known, vec![after]),
        if query.id.is_some() {
            Check::of(super::replay::MATCH_POSITION, params.clone())
        } else {
            Check::of("TRUE", Vec::new())
        },
        pools(&sql, params.clone()),
        Statement::new(sql, params),
    ];
    let [known, check, pools, mut rows] = state.store.read_as(&caller, statements).await?;
    if !found(&known)? {
        return Err(bad_cursor().into());
    }
    let pending = Check::pending(&check)?;
    if query.id.is_some() && pending > 0 {
        return Err(ReadError::Unavailable);
    }
    let view = View {
        fresh: Freshness::new(now, settings.market.stale_after_seconds)?,
        near_edge_percent: settings.portfolio.near_edge_percent,
        places: settings.market.candle_places,
    };
    let limit = usize::try_from(limit).map_err(|_| ReadError::InvalidOutput)?;
    let more = rows.len() > limit;
    rows.truncate(limit);
    let rows: Vec<Row> = parse(&rows)?;
    let pools = named(&pools, view.fresh)?;
    let positions = rows
        .iter()
        .filter_map(|row| {
            let pool = pools.get(&row.position.pool_id)?;
            Some(row.wire(pool, view))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if query.id.is_some() {
        return positions.into_iter().next().ok_or_else(|| missing().into());
    }
    let last = rows.last().filter(|_| more);
    Ok(json!({
        "positions": positions,
        "nextCursor": last.map(|row| cursor(&row.id)).transpose()?,
        "pending": pending,
        "asOf": rows.iter().map(|row| row.valued_at).fold(now, i64::min),
    }))
}

pub(super) async fn one(
    State(state): State<super::State>,
    headers: HeaderMap,
    path: super::path::Parts,
) -> Response {
    let query = || {
        Ok(Query {
            id: Some(super::replay::parse_id(path)?),
            limit: Some(1),
            cursor: None,
        })
    };
    account::answer(state, &headers, "getTelegramPosition", query, read).await
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listPositions", query, read).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cursor_is_the_id_of_a_holding() {
        let id = "0190a0b0-0000-7000-8000-0000000000ff";
        let text = cursor(id).unwrap();
        assert_eq!((text.len(), holding(&text).as_deref()), (22, Some(id)));
        // The last character holds two bits of the id; the others may be anything.
        let loose = format!("{}_", &text[..21]);
        assert_eq!(holding(&loose).as_deref(), Some(id));
        for bad in ["", "abc", &"é".repeat(11), &"=".repeat(22), &"a".repeat(23)] {
            assert_eq!(holding(bad), None, "{bad}");
        }
        assert!(cursor("0190").is_err());
    }
}
