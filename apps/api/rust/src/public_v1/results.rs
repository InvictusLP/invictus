//! The results of closed positions, as the portfolio pages share them: the period and chain they are asked for, the
//! rows by token, pair, pool or position, and the figures they are made of. A figure the ledger could not value is
//! unavailable with its reason, never 0 and never a partial sum shown as whole.
use std::collections::HashMap;

use invictus_protocols::Int;
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};

use super::{
    ReadError, address,
    card::{self, Card, StoredToken},
    chain_slug,
    http::Problem,
    input::Input,
    measurement::{Freshness, Measured, decimal, unavailable},
    ratio,
    store::{Param, Statement, parse},
};

/// Closed results per page, the contract's bound on a page of rows.
pub(super) const ROWS: i64 = 25;
const DAY: i64 = 86_400;
const PERIODS: [&str; 3] = ["7d", "14d", "30d"];
const GROUPS: [&str; 4] = ["token", "pair", "pool", "position"];

/// Of a statement whose `$1` is the CAIP-2 id of the chain asked for, or null for every chain.
pub(super) const ON_CHAIN: &str = "($1::text IS NULL OR p.chain_no =
  (SELECT chain_no FROM network.chains WHERE caip2 = $1::text AND enabled))";
/// The rollup rows of that chain; the row of every chain has none.
pub(super) const ROLLUP: &str = "chain_no IS NOT DISTINCT FROM
  (SELECT chain_no FROM network.chains WHERE caip2 = $1::text AND enabled)";
/// The closed holdings of a period, `$2` to `$3` in Unix seconds.
pub(super) const IN_PERIOD: &str = "h.status = 'closed' AND h.closed_at >= to_timestamp($2::bigint) AND h.closed_at < to_timestamp($3::bigint)";

/// What a portfolio page is asked for.
pub(super) struct Asked {
    pub(super) chain: Option<&'static str>,
    pub(super) period: Option<&'static str>,
    pub(super) group: &'static str,
    pub(super) month: Option<String>,
    pub(super) cursor: Option<String>,
}

fn is_month(text: &str) -> bool {
    text.len() == 7
        && text.bytes().enumerate().all(|(at, b)| {
            if at == 4 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}

impl Asked {
    /// The part both ways of asking share, and the input the rest is read from.
    fn shared(raw: Option<&str>) -> Result<(Input, Self), Problem> {
        let mut input = Input::query(raw)?;
        let asked = Self {
            chain: input.some_chain(),
            period: input.choice("period", &PERIODS, None),
            group: input.choice("group", &GROUPS, None).unwrap_or("position"),
            month: None,
            cursor: None,
        };
        Ok((input, asked))
    }

    pub(super) fn parse(raw: Option<&str>) -> Result<Self, Problem> {
        let (mut input, mut asked) = Self::shared(raw)?;
        if input.has("month") {
            let message = r"Invalid string: must match pattern /^\d{4}-\d{2}$/";
            asked.month = input.matching("month", is_month, message);
        }
        input.finish()?;
        Ok(asked)
    }

    /// A further page, which the contract asks for by its cursor.
    pub(super) fn parse_further(raw: Option<&str>) -> Result<Self, Problem> {
        let (mut input, mut asked) = Self::shared(raw)?;
        asked.cursor = input.required_text("cursor", 1, 64);
        input.finish()?;
        Ok(asked)
    }

    /// The chain and the UTC days of the period ending with today: from the start of its first day to that of tomorrow.
    pub(super) fn period(&self, otherwise: &'static str, now: i64) -> Period {
        let name = self.period.unwrap_or(otherwise);
        let days = match name {
            "7d" => 7,
            "14d" => 14,
            _ => 30,
        };
        let to = (now.div_euclid(DAY) + 1) * DAY;
        Period {
            name,
            days,
            params: vec![
                self.chain(),
                Param::Integer(to - days * DAY),
                Param::Integer(to),
            ],
        }
    }

    pub(super) fn chain(&self) -> Param {
        Param::Text(self.chain.map(str::to_owned))
    }

    /// Answers a row when the chain asked for is one this environment follows.
    pub(super) fn known_chain(&self) -> Statement {
        let sql = "SELECT 1 AS n WHERE $1::text IS NULL
          OR EXISTS (SELECT 1 FROM network.chains WHERE caip2 = $1::text AND enabled)";
        Statement::new(sql, vec![self.chain()])
    }
}

pub(super) fn require_chain(known: &[String]) -> Result<(), ReadError> {
    if known.is_empty() {
        return Err(Problem::not_found("No such chain").into());
    }
    Ok(())
}

pub(super) struct Period {
    pub(super) name: &'static str,
    pub(super) days: i64,
    /// `$1` to `$3` of the statements over it.
    pub(super) params: Vec<Param>,
}

/// When the rollup of the chain was built.
pub(super) fn built(chain: Param) -> Statement {
    let sql = format!(
        "SELECT extract(epoch FROM as_of)::bigint AS at, realized_usd::text AS realized,
           capital_usd::text AS capital, partial
         FROM portfolio.totals WHERE {ROLLUP}"
    );
    Statement::new(sql, vec![chain])
}

#[derive(Deserialize)]
pub(super) struct Built {
    pub(super) at: u64,
    pub(super) realized: Option<String>,
    pub(super) capital: Option<String>,
    pub(super) partial: bool,
}

pub(super) const NOT_BUILT: &str = "the rollup is not built yet";

/// A stored USD figure as a measured one: the value as written, or why it is not there.
pub(super) fn stored(
    value: Option<&str>,
    observed_at: u64,
    reason: &str,
) -> Result<Measured<String>, ReadError> {
    match value {
        None => unavailable(reason),
        Some(value) => Ok(Measured::Exact {
            value: decimal(value)?,
            observed_at,
        }),
    }
}

/// `part` over `whole` in percent, to four places toward zero.
pub(super) fn percent(
    part: Option<&str>,
    whole: Option<&str>,
    observed_at: u64,
) -> Result<Measured<String>, ReadError> {
    let (Some(part), Some(whole)) = (part, whole) else {
        return unavailable("a figure of the position is not valued");
    };
    let (part, whole) = (ratio::read(part)?, ratio::read(whole)?);
    if ratio::is_zero(&whole) {
        return unavailable("no capital to compare to");
    }
    let (mut above, mut below) = (
        part.numerator * whole.denominator,
        part.denominator * whole.numerator,
    );
    if below < Int::ZERO {
        (above, below) = (-above, -below);
    }
    Ok(Measured::Exact {
        value: ratio::write(&ratio::percent(above, below)?, 4)?,
        observed_at,
    })
}

/// The pools the rows of `page` name in `pool_id`, by their stored cards.
pub(super) fn pools(page: &str, params: Vec<Param>) -> Statement {
    let sql = format!(
        "SELECT {} FROM market.pool_cards c {}
         LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'
         WHERE c.pool_id IN (SELECT pool_id FROM ({page}) page)",
        card::COLUMNS,
        card::JOINS
    );
    Statement::new(sql, params)
}

/// A pool as a position's row names it, by its id. One whose tokens have no valid reference is left out.
pub(super) fn named(rows: &[String], fresh: Freshness) -> Result<HashMap<i64, Value>, ReadError> {
    let mut pools = HashMap::new();
    for card in parse::<Card>(rows)? {
        if let Some(Value::Object(mut whole)) = card.wire(fresh)? {
            let names = ["identity", "base", "quote", "feePercent", "spacing"];
            let pool = names.map(|name| {
                let value = whole.remove(name).unwrap_or_default();
                (name.to_owned(), value)
            });
            pools.insert(card.pool_id, Value::Object(pool.into_iter().collect()));
        }
    }
    Ok(pools)
}

/// A position by its pool and its reference in it.
#[derive(Deserialize)]
pub(super) struct Position {
    pub(super) pool_id: i64,
    caip2: String,
    protocol: String,
    variant: String,
    deployment: String,
    pool_ref: String,
    position_ref: String,
}

pub(super) const POSITION: &str =
    "p.pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
  encode(p.pool_ref, 'hex') AS pool_ref, encode(pos.position_ref, 'hex') AS position_ref";
/// From the holdings `h` to what names their positions.
pub(super) const POSITION_JOINS: &str = "
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id";

impl Position {
    /// `chain:protocol:variant:deployment:poolKey:ref`, no part holding a colon. An EVM reference is the position
    /// token's number in decimal, a Solana one its account in base58.
    pub(super) fn id(&self) -> Result<String, ReadError> {
        let chain = chain_slug(&self.caip2)?;
        let reference = if chain == "solana" {
            address::text(chain, &self.position_ref)?
        } else {
            Int::parse_bytes(self.position_ref.as_bytes(), 16)
                .ok_or(ReadError::InvalidOutput)?
                .to_string()
        };
        Ok([
            chain,
            &self.protocol,
            &self.variant,
            &self.deployment,
            &address::text(chain, &self.pool_ref)?,
            &reference,
        ]
        .join(":"))
    }
}

/// What one or many closed positions came to.
#[derive(Deserialize)]
struct Figures {
    capital: Option<String>,
    exit: Option<String>,
    fees: Option<String>,
    realized: Option<String>,
    gas: Option<String>,
    net: Option<String>,
    partial: bool,
}

impl Figures {
    fn wire(
        &self,
        key: &str,
        subject: &Value,
        (closed, wins): (u64, u64),
        at: u64,
        reason: &str,
    ) -> Result<Value, ReadError> {
        let usd = |value: &Option<String>| stored(value.as_deref(), at, reason);
        let of_capital =
            |part: &Option<String>| percent(part.as_deref(), self.capital.as_deref(), at);
        Ok(json!({
            "key": key,
            "subject": subject,
            "capitalUsd": usd(&self.capital)?,
            "exitUsd": usd(&self.exit)?,
            "feesUsd": usd(&self.fees)?,
            "realizedUsd": usd(&self.realized)?,
            "gasUsd": usd(&self.gas)?,
            "netUsd": usd(&self.net)?,
            "feesPercent": of_capital(&self.fees)?,
            "netPercent": of_capital(&self.net)?,
            "closed": closed,
            "wins": wins,
            "partial": self.partial,
        }))
    }
}

/// One closed holding with its pool and position.
#[derive(Deserialize)]
pub(super) struct Closed {
    #[serde(flatten)]
    position: Position,
    opened: u64,
    closed: u64,
    #[serde(flatten)]
    figures: Figures,
}

/// The closed holdings `matching` picks and orders, where `h` is the holding and `p` its pool.
pub(super) fn closed(matching: &str) -> String {
    format!(
        "SELECT {POSITION}, extract(epoch FROM h.opened_at)::bigint AS opened,
  extract(epoch FROM h.closed_at)::bigint AS closed, h.capital_usd::text AS capital, h.exit_usd::text AS exit,
  h.fees_usd::text AS fees, h.realized_usd::text AS realized, h.gas_usd::text AS gas, h.net_usd::text AS net, h.partial
FROM portfolio.holdings h {POSITION_JOINS}
WHERE h.status = 'closed' AND {ON_CHAIN} AND {matching}"
    )
}

impl Closed {
    /// The result row of its position, or `None` when its pool cannot be named.
    pub(super) fn wire(&self, pools: &HashMap<i64, Value>) -> Result<Option<Value>, ReadError> {
        let Some(pool) = pools.get(&self.position.pool_id) else {
            return Ok(None);
        };
        let id = self.position.id()?;
        let held = self
            .closed
            .checked_sub(self.opened)
            .ok_or(ReadError::InvalidOutput)?;
        let subject = json!({
            "kind": "position", "id": id, "pool": pool, "openedAt": self.opened, "closedAt": self.closed,
            "heldSeconds": held,
        });
        let net = self.figures.net.as_deref().map(ratio::read).transpose()?;
        let won = net.is_some_and(|net| net.numerator > Int::ZERO);
        let reason = "the position is not valued yet";
        let counts = (1, u64::from(won));
        self.figures
            .wire(&id, &subject, counts, self.closed, reason)
            .map(Some)
    }
}

#[derive(Deserialize)]
struct Token {
    id: String,
    caip2: String,
    address: Option<String>,
    symbol: Option<String>,
    name: Option<String>,
    logo: Option<String>,
    decimals: Option<u8>,
}

/// The holdings of a period that share a key.
#[derive(Deserialize)]
struct Aggregate {
    key: String,
    pool_id: i64,
    closed: u64,
    wins: u64,
    last: u64,
    #[serde(flatten)]
    figures: Figures,
    chains: Vec<String>,
}

/// One page of a period's closed results, grouped.
pub(super) struct Rows {
    group: &'static str,
    offset: i64,
    page: String,
    params: Vec<Param>,
}

impl Rows {
    pub(super) fn new(group: &'static str, period: &Period, offset: i64) -> Self {
        let page = match group {
            "position" => closed(&format!(
                "{IN_PERIOD} ORDER BY h.net_usd DESC NULLS LAST, h.id LIMIT $4::bigint OFFSET $5::bigint"
            )),
            "token" => aggregate(
                "k.key",
                "CROSS JOIN LATERAL unnest(ARRAY[c.token0_id, c.token1_id]) AS k(key)",
            ),
            "pair" => aggregate("c.pair_id", ""),
            _ => aggregate("c.pool_id", ""),
        };
        let bounds = vec![Param::Integer(ROWS + 1), Param::Integer(offset)];
        Self {
            group,
            offset,
            page,
            params: [period.params.clone(), bounds].concat(),
        }
    }

    /// The page and one row more, the pools it names and the tokens it names.
    pub(super) fn statements(&self) -> [Statement; 3] {
        let tokens = if self.group == "token" {
            let sql = format!(
                "SELECT t.token_id::text AS id, ch.caip2, encode(t.address, 'hex') AS address, t.symbol, t.name,
                   t.logo_url AS logo, t.decimals
                 FROM asset.tokens t JOIN network.chains ch ON ch.chain_no = t.chain_no
                 WHERE t.token_id IN (SELECT key::bigint FROM ({}) page)",
                self.page
            );
            Statement::new(sql, self.params.clone())
        } else {
            Statement::new("SELECT 1 AS id WHERE false", Vec::new())
        };
        [
            Statement::new(self.page.clone(), self.params.clone()),
            pools(&self.page, self.params.clone()),
            tokens,
        ]
    }

    /// The rows of the page and the cursor of the next one. A row whose pool or token cannot be named is left out.
    pub(super) fn wire(
        &self,
        [page, pools, tokens]: [&[String]; 3],
        fresh: Freshness,
    ) -> Result<(Vec<Value>, Option<String>), ReadError> {
        let limit = usize::try_from(ROWS).map_err(|_| ReadError::InvalidOutput)?;
        let next = (page.len() > limit).then(|| (self.offset + ROWS).to_string());
        let page = &page[..page.len().min(limit)];
        let pools = named(pools, fresh)?;
        let rows = if self.group == "position" {
            parse::<Closed>(page)?
                .iter()
                .filter_map(|row| row.wire(&pools).transpose())
                .collect::<Result<Vec<_>, _>>()?
        } else {
            let tokens = tokens_by_id(tokens)?;
            parse::<Aggregate>(page)?
                .iter()
                .filter_map(|row| self.grouped(row, &pools, &tokens).transpose())
                .collect::<Result<Vec<_>, _>>()?
        };
        Ok((rows, next))
    }

    fn grouped(
        &self,
        row: &Aggregate,
        pools: &HashMap<i64, Value>,
        tokens: &HashMap<String, Value>,
    ) -> Result<Option<Value>, ReadError> {
        let pool = pools.get(&row.pool_id);
        let subject = match (self.group, pool) {
            ("token", _) => tokens
                .get(&row.key)
                .map(|token| json!({"kind": "token", "token": token})),
            ("pool", Some(pool)) => Some(json!({"kind": "pool", "pool": pool})),
            (_, Some(pool)) => {
                let chains = row.chains.iter().map(|chain| chain_slug(chain));
                let chains = chains.collect::<Result<Vec<_>, _>>()?;
                Some(json!({
                    "kind": "pair", "base": pool["base"], "quote": pool["quote"], "chains": chains,
                }))
            }
            _ => None,
        };
        let Some(subject) = subject else {
            return Ok(None);
        };
        let key = format!("{}:{}", self.group, row.key);
        let reason = "a result of the group is not valued yet";
        let counts = (row.closed, row.wins);
        row.figures
            .wire(&key, &subject, counts, row.last, reason)
            .map(Some)
    }
}

fn tokens_by_id(rows: &[String]) -> Result<HashMap<String, Value>, ReadError> {
    let mut tokens = HashMap::new();
    for row in parse::<Token>(rows)? {
        let stored = StoredToken {
            address: row.address.as_deref(),
            symbol: row.symbol.as_deref(),
            name: row.name.as_deref(),
            logo: row.logo.as_deref(),
            decimals: row.decimals,
        };
        if let Some(token) = stored.wire(chain_slug(&row.caip2)?)? {
            tokens.insert(row.id, json!(token));
        }
    }
    Ok(tokens)
}

/// The closed holdings of the period by `key`. A pair is the pool's pair and a token is either of its two (a position
/// counts under each). A sum is given only when every holding of the group has the figure.
fn aggregate(key: &str, keys: &str) -> String {
    let columns = ["capital", "exit", "fees", "realized", "gas", "net"];
    let sums = columns.map(|name| {
        format!(
            "CASE WHEN count(c.{name}_usd) = count(*) THEN sum(c.{name}_usd)::text END AS {name}"
        )
    });
    let whole = columns.map(|name| format!("c.{name}_usd IS NULL"));
    format!(
        "WITH closed AS (
  SELECT h.id, p.pool_id, p.pair_id, p.token0_id, p.token1_id, p.chain_no, h.closed_at, h.capital_usd, h.exit_usd,
    h.fees_usd, h.realized_usd, h.gas_usd, h.net_usd, h.partial
  FROM portfolio.holdings h
  JOIN market.positions pos ON pos.position_id = h.position_id
  JOIN market.pools p ON p.pool_id = pos.pool_id
  WHERE {IN_PERIOD} AND {ON_CHAIN})
SELECT {key}::text AS key, min(c.pool_id) AS pool_id, count(*) AS closed, count(*) FILTER (WHERE c.net_usd > 0) AS wins,
  extract(epoch FROM max(c.closed_at))::bigint AS last, {}, bool_or(c.partial OR {}) AS partial,
  array_agg(DISTINCT ch.caip2) AS chains
FROM closed c {keys}
JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
GROUP BY {key}
ORDER BY sum(c.net_usd) DESC NULLS LAST, {key} LIMIT $4::bigint OFFSET $5::bigint",
        sums.join(", "),
        whole.join(" OR ")
    )
}

/// Whether a statement found a row, whatever it holds.
pub(super) fn found(rows: &[String]) -> Result<bool, ReadError> {
    Ok(!parse::<IgnoredAny>(rows)?.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(raw: &str) -> Asked {
        Asked::parse(Some(raw)).ok().unwrap()
    }

    #[test]
    fn a_period_is_whole_utc_days_ending_with_today() {
        let period = asked("period=7d").period("30d", 10 * DAY + 5);
        let bounds: Vec<_> = period.params[1..]
            .iter()
            .map(|param| match param {
                Param::Integer(at) => at / DAY,
                _ => -1,
            })
            .collect();
        assert_eq!((period.name, period.days, bounds), ("7d", 7, vec![4, 11]));
        assert_eq!(asked("").period("30d", 0).days, 30);
        for bad in ["month=2026-1", "month=2026-01-", "period=8d", "cursor=1"] {
            assert!(Asked::parse(Some(bad)).is_err(), "{bad}");
        }
        assert!(
            Asked::parse_further(Some("")).is_err(),
            "a page needs its cursor"
        );
    }

    #[test]
    fn a_percent_is_cut_toward_zero_and_needs_a_whole() {
        let shown = |part, whole| match percent(part, whole, 5).unwrap() {
            Measured::Exact { value, .. } => value,
            Measured::Unavailable { reason } | Measured::Stale { value: reason, .. } => reason,
        };
        assert_eq!(shown(Some("1"), Some("3")), "33.3333");
        assert_eq!(shown(Some("-1"), Some("3")), "-33.3333");
        assert_eq!(shown(Some("1"), Some("-3")), "-33.3333");
        assert_eq!(shown(Some("1"), Some("0")), "no capital to compare to");
        assert_eq!(
            shown(None, Some("1")),
            "a figure of the position is not valued"
        );
    }

    #[test]
    fn a_position_is_named_by_its_token_number_or_its_account() {
        let position = |caip2: &str, pool: String, reference: String| Position {
            pool_id: 1,
            caip2: caip2.to_owned(),
            protocol: "p".to_owned(),
            variant: "v".to_owned(),
            deployment: "d".to_owned(),
            pool_ref: pool,
            position_ref: reference,
        };
        let evm = position("eip155:8453", "ab".repeat(20), "0100".to_owned());
        assert_eq!(
            evm.id().unwrap(),
            format!("base:p:v:d:0x{}:256", "ab".repeat(20))
        );
        let broken = position(
            "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
            "ab".repeat(32),
            "0100".to_owned(),
        );
        assert_eq!(broken.id(), Err(ReadError::InvalidOutput));
    }
}
