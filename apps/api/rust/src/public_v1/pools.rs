use axum::{extract, response::Response};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

use super::{
    ReadError, State, Store, answer, discover_chains,
    facets::PROTOCOLS,
    measurement::{Freshness, bounded_text, decimal, nonnegative_integer, unavailable},
    read_transaction, unix_seconds,
};

const READ: &str = include_str!("pools.sql");
const CENSUS: &str = "SELECT d.total, floor(extract(epoch FROM d.as_of))::bigint, NULL::text, c.caip2 FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no) WHERE d.tab='all' AND CASE WHEN $1::text IS NULL THEN d.chain_no IS NULL
  ELSE c.caip2 = ANY(string_to_array($1::text, ',')) AND c.enabled END";
// For a filtered empty page, require the producer's positive hook-census witness, not all pools.
const HOOK_CENSUS: &str = "
 SELECT CASE WHEN jsonb_typeof(d.facets->'hooked') = 'number'
     AND (d.facets->>'hooked') ~ '^(0|[1-9][0-9]{0,9})$'
   THEN CASE WHEN (d.facets->>'hooked')::bigint <= d.total
      THEN (d.facets->>'hooked')::integer END END,
   floor(extract(epoch FROM d.as_of))::bigint, NULL::text, c.caip2
 FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no)
 WHERE d.tab='all' AND CASE WHEN $1::text IS NULL THEN d.chain_no IS NULL
  ELSE c.caip2 = ANY(string_to_array($1::text, ',')) AND c.enabled END";
const PROTOCOL_CENSUS: &str = "
 SELECT CASE WHEN selected.known = selected.requested AND selected.summed <= d.total
             THEN selected.summed::integer END,
   floor(extract(epoch FROM d.as_of))::bigint, selected.breakdown, c.caip2
 FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no)
 CROSS JOIN LATERAL (
   SELECT count(amount) AS known, count(*) AS requested, sum(amount) AS summed,
          jsonb_object_agg(slug, amount)::text AS breakdown
   FROM (
     SELECT slug, CASE
          WHEN jsonb_typeof(d.facets->'protocols'->slug) = 'number'
           AND (d.facets->'protocols'->>slug) ~ '^(0|[1-9][0-9]{0,9})$'
          THEN (d.facets->'protocols'->>slug)::bigint
     END AS amount
     FROM unnest(string_to_array($2::text, ',')) AS protocols(slug)
   ) counts
 ) selected
 WHERE d.tab='all' AND CASE WHEN $1::text IS NULL THEN d.chain_no IS NULL
  ELSE c.caip2 = ANY(string_to_array($1::text, ',')) AND c.enabled END";
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
const MARKET_STALE_SECONDS: u64 = 900; // Pinned apps/api/src/settings.ts: api.market default.

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Sort {
    #[default]
    Tvl,
    Volume,
    Fees,
    Apr,
    Price,
    Fdv,
    #[serde(rename = "marketCap")]
    MarketCap,
    Age,
}

impl Sort {
    const fn sql_key(self) -> &'static str {
        match self {
            Self::Tvl => "tvl",
            Self::Volume => "volume",
            Self::Fees => "fees",
            Self::Apr => "apr",
            Self::Price => "price",
            Self::Fdv => "fdv",
            Self::MarketCap => "marketCap",
            Self::Age => "age",
        }
    }

    const fn uses_window(self) -> bool {
        matches!(self, Self::Volume | Self::Fees | Self::Apr)
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Continuation {
    version: u8,
    chain: Option<String>,
    timeframe: String,
    asc: bool,
    #[serde(alias = "tvl")]
    value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sort: Option<Sort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hooked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protocol: Option<String>,
    id: i64,
}

struct Query {
    chains: Vec<&'static str>,
    chain_scope: Option<String>,
    timeframe: String,
    sort: Sort,
    asc: bool,
    limit: usize,
    hooked: bool,
    protocols: Vec<&'static str>,
    protocol_scope: Option<String>,
    continuation: Option<Continuation>,
}

fn parse_query(raw: Option<String>) -> Result<Query, ReadError> {
    let raw = raw.as_deref().unwrap_or_default();
    if raw.len() > 4096 {
        return Err(ReadError::InvalidPoolQuery);
    }
    let mut seen = BTreeSet::new();
    let mut chains = Vec::new();
    let mut timeframe = "1d".to_owned();
    let mut sort = Sort::default();
    let mut asc = false;
    let mut hooked = false;
    let mut protocols = Vec::new();
    let mut limit = 25;
    let mut token = None;
    for (name, value) in url::form_urlencoded::parse(raw.as_bytes()) {
        if !seen.insert(name.to_string()) {
            return Err(ReadError::InvalidPoolQuery);
        }
        match name.as_ref() {
            "tab" if value == "all" => {}
            "sort" if value == "tvl" => sort = Sort::Tvl,
            "sort" if value == "volume" => sort = Sort::Volume,
            "sort" if value == "fees" => sort = Sort::Fees,
            "sort" if value == "apr" => sort = Sort::Apr,
            "sort" if value == "price" => sort = Sort::Price,
            "sort" if value == "fdv" => sort = Sort::Fdv,
            "sort" if value == "marketCap" => sort = Sort::MarketCap,
            "sort" if value == "age" => sort = Sort::Age,
            "protocols" => {
                for id in value.split(',') {
                    if protocols.len() == PROTOCOLS.len() {
                        return Err(ReadError::InvalidPoolQuery);
                    }
                    let member = PROTOCOLS
                        .into_iter()
                        .find(|candidate| *candidate == id)
                        .ok_or(ReadError::InvalidPoolQuery)?;
                    if protocols.contains(&member) {
                        return Err(ReadError::InvalidPoolQuery);
                    }
                    protocols.push(member);
                }
                protocols.sort_unstable();
            }
            "hasHook" if value == "true" => hooked = true,
            "hasHook" => return Err(ReadError::InvalidPoolQuery),
            "chain" => chains = discover_chains(&value).ok_or(ReadError::InvalidPoolQuery)?,
            "timeframe" if matches!(value.as_ref(), "5m" | "15m" | "30m" | "1h" | "4h" | "1d") => {
                timeframe = value.into_owned()
            }
            "direction" if value == "asc" || value == "desc" => asc = value == "asc",
            "limit" => {
                limit = value
                    .parse::<usize>()
                    .ok()
                    .filter(|v| (1..=100).contains(v))
                    .ok_or(ReadError::InvalidPoolQuery)?
            }
            "cursor" if value.len() <= 768 => token = Some(value.into_owned()),
            "tab" | "sort" | "timeframe" | "direction" | "cursor" => {
                return Err(ReadError::InvalidPoolQuery);
            }
            _ => return Err(ReadError::UnsupportedScope),
        }
    }
    if hooked && !protocols.is_empty() {
        // The separate Hook and protocol censuses do not establish their intersection.
        return Err(ReadError::UnsupportedScope);
    }
    let protocol_scope = (!protocols.is_empty()).then(|| protocols.join(","));
    let chain_scope = (!chains.is_empty()).then(|| chains.join(","));
    let continuation = token
        .as_deref()
        .map(|token| {
            let bytes = URL_SAFE_NO_PAD
                .decode(token)
                .map_err(|_| ReadError::InvalidPoolQuery)?;
            let c: Continuation =
                serde_json::from_slice(&bytes).map_err(|_| ReadError::InvalidPoolQuery)?;
            let cursor_sort = match (c.version, c.sort, chains.len(), protocols.len()) {
                (1, None, 0..=1, 0..=1) => Sort::Tvl,
                (2, Some(sort), 0..=1, 0..=1) => sort,
                (3, Some(sort), 0..=1, 2..) => sort,
                (4, Some(sort), 2.., _) => sort,
                _ => return Err(ReadError::InvalidPoolQuery),
            };
            if cursor_sort != sort
                || c.chain.as_deref() != chain_scope.as_deref()
                || c.timeframe != timeframe
                || c.asc != asc
                || c.hooked != hooked.then_some(true)
                || c.protocol.as_deref() != protocol_scope.as_deref()
                || c.id <= 0
                || c.value.as_deref().is_some_and(|v| decimal(v).is_err())
            {
                return Err(ReadError::InvalidPoolQuery);
            }
            Ok(c)
        })
        .transpose()?;
    Ok(Query {
        chains,
        chain_scope,
        timeframe,
        sort,
        asc,
        limit,
        hooked,
        protocols,
        protocol_scope,
        continuation,
    })
}

#[derive(Deserialize)]
struct Token {
    address: Option<String>,
    symbol: String,
    name: String,
    logo: Option<String>,
    decimals: u8,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stamp {
    source: String,
    observed_at: i64,
}

#[derive(Deserialize)]
struct Sources {
    exclusions: Option<String>,
    #[serde(default)]
    figures: BTreeMap<String, Stamp>,
}

#[derive(Deserialize)]
struct Row {
    pool_id: i64,
    caip2: String,
    protocol: String,
    variant: String,
    deployment: String,
    pool_model: String,
    pool_ref: String,
    fee: Option<String>,
    spacing: Option<i32>,
    family: String,
    hook: Option<String>,
    launchpad_slug: Option<String>,
    launchpad_name: Option<String>,
    tags: Vec<String>,
    pool_at: Option<i64>,
    token_at: Option<i64>,
    price: Option<String>,
    cap: Option<String>,
    fdv: Option<String>,
    circulating: Option<String>,
    tvl: Option<String>,
    sort_key: Option<String>,
    future_rank: bool,
    gaps: BTreeMap<String, String>,
    sources: Sources,
    managed: bool,
    as_of: i64,
    base: Token,
    quote: Token,
    price_change: Option<String>,
    volume: Option<String>,
    fees: Option<String>,
    apr: Option<String>,
    trend: Option<Vec<String>>,
    tvl_change: Option<String>,
    volume_change: Option<String>,
    fees_change: Option<String>,
    apr_change: Option<String>,
    window_at: Option<i64>,
}

fn lowercase_hex(s: &str, chars: usize) -> bool {
    s.len() == chars
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn address(hex: &str, bytes: usize, solana: bool) -> Result<String, ReadError> {
    if !lowercase_hex(hex, bytes * 2) {
        return Err(ReadError::InvalidOutput);
    }
    if !solana {
        return Ok(format!("0x{hex}"));
    }
    let decoded = (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| ReadError::InvalidOutput)?;
    Ok(bs58::encode(decoded).into_string())
}

fn registry_slug(s: &str, max: usize) -> Result<(), ReadError> {
    bounded_text(s, max)?;
    let leading = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    if !s.bytes().next().is_some_and(leading)
        || !s.bytes().all(|c| leading(c) || b"._-".contains(&c))
    {
        return Err(ReadError::InvalidOutput);
    }
    Ok(())
}

impl Token {
    fn wire(&self, chain: &str, solana: bool) -> Result<Value, ReadError> {
        bounded_text(&self.symbol, 64)?;
        bounded_text(&self.name, 128)?;
        if self.decimals > 36 {
            return Err(ReadError::InvalidOutput);
        }
        let address = self
            .address
            .as_deref()
            .map(|value| address(value, if solana { 32 } else { 20 }, solana))
            .transpose()?;
        let logo = self.logo.as_deref().filter(|logo| lowercase_hex(logo, 64));
        Ok(
            json!({"chain":chain,"address":address,"symbol":self.symbol,"name":self.name,
            "logo":logo,"decimals":self.decimals}),
        )
    }
}

impl Row {
    fn wire(&self, fresh: Freshness) -> Result<Value, ReadError> {
        // The authoritative managed projector/fence is not yet wired to this read cohort.
        if self.managed {
            return Err(ReadError::Unavailable);
        }
        let chain = super::CHAINS
            .iter()
            .find_map(|&(name, id)| (id == self.caip2).then_some(name))
            .ok_or(ReadError::UnknownChain)?;
        let solana = chain == "solana";
        registry_slug(&self.protocol, 32)?;
        registry_slug(&self.variant, 32)?;
        registry_slug(&self.deployment, 64)?;
        let (kind, size) = match (solana, self.pool_model.as_str()) {
            (true, "account") => ("account", 32),
            (false, "singleton") => ("id", 32),
            (false, "contract") if self.pool_ref.bytes().any(|b| b != b'0') => ("address", 20),
            _ => return Err(ReadError::InvalidOutput),
        };
        if self.tags.len() > 4
            || self
                .tags
                .iter()
                .any(|t| !matches!(t.as_str(), "new" | "dynamic-fee" | "rwa"))
            || self.sources.figures.len() > 64
        {
            return Err(ReadError::InvalidOutput);
        }
        for (name, stamp) in &self.sources.figures {
            bounded_text(name, 40)?;
            bounded_text(&stamp.source, 40)?;
            nonnegative_integer(stamp.observed_at)?;
        }
        if let Some(exclusions) = self.sources.exclusions.as_deref() {
            bounded_text(exclusions, 64)?;
        }
        let number = |value: Option<&str>, at: Option<i64>, reason: &str| match (value, at) {
            (Some(v), Some(at)) => fresh.seen(decimal(v)?, at, false),
            _ => unavailable(reason),
        };
        let card = |v: Option<&str>, name: &str| {
            number(
                v,
                Some(self.as_of),
                self.gaps
                    .get(name)
                    .map_or("not computed yet", String::as_str),
            )
        };
        let window = |v: Option<&str>| number(v, self.window_at, "no figure for this timeframe");
        let change = |v: Option<&str>| number(v, self.window_at, "no earlier figure to compare");
        let supply = |v: Option<&str>, name: &str| {
            if self.sources.exclusions.is_some() {
                card(v, name)
            } else {
                unavailable("circulating supply is not reviewed yet")
            }
        };
        let created = |v: Option<i64>, reason: &str| match v {
            Some(v) => fresh.seen(nonnegative_integer(v)?, self.as_of, false),
            None => unavailable(reason),
        };
        let trend = match (self.trend.as_ref(), self.window_at) {
            (Some(v), Some(at)) if (2..=64).contains(&v.len()) => fresh.seen(
                v.iter()
                    .map(|x| decimal(x))
                    .collect::<Result<Vec<_>, _>>()?,
                at,
                false,
            )?,
            (Some(v), _) if v.len() > 64 => return Err(ReadError::InvalidOutput),
            _ => unavailable("no price trend for this timeframe")?,
        };
        let spacing = match (self.spacing, self.family.as_str()) {
            (Some(n), kind @ ("tick" | "bin")) if n > 0 => {
                json!({"kind":if kind=="tick" {"tick-spacing"} else {"bin-step"},"value":n})
            }
            (Some(_), "tick" | "bin") => return Err(ReadError::InvalidOutput),
            _ => Value::Null,
        };
        let launchpad = match (&self.launchpad_slug, &self.launchpad_name) {
            (Some(id), Some(name)) => {
                bounded_text(id, 32)?;
                bounded_text(name, 64)?;
                json!({"id":id,"name":name})
            }
            (None, None) => Value::Null,
            _ => return Err(ReadError::InvalidOutput),
        };
        let hook = self
            .hook
            .as_deref()
            .map(|h| address(h, 20, false).map(|address| json!({"address":address})))
            .transpose()?;
        Ok(json!({
          "identity":{"chain":chain,"protocol":self.protocol,"variant":self.variant,"deployment":self.deployment,
            "poolKey":{"kind":kind,"value":address(&self.pool_ref,size,solana)?}},
          "base":self.base.wire(chain,solana)?,"quote":self.quote.wire(chain,solana)?,
          "feePercent":number(self.fee.as_deref(),Some(self.as_of),"the fee is not stored")?,"spacing":spacing,
          "launchpad":launchpad,"hook":hook,"tags":self.tags,
          "createdAt":created(self.pool_at,"the creation time is not known")?,
          "tokenCreatedAt":created(self.token_at,"the creation time is not known")?,
          "priceUsd":card(self.price.as_deref(),"price_usd")?,"priceChangePercent":window(self.price_change.as_deref())?,
          "marketCapUsd":supply(self.cap.as_deref(),"market_cap_usd")?,
          "marketCapChangePercent":unavailable::<String>("not stored")?,
          "fdvUsd":card(self.fdv.as_deref(),"fdv_usd")?,"circulatingPercent":supply(self.circulating.as_deref(),"circulating_pct")?,
          "tvlUsd":card(self.tvl.as_deref(),"tvl_usd")?,"tvlChangePercent":change(self.tvl_change.as_deref())?,
          "volumeUsd":window(self.volume.as_deref())?,"volumeChangePercent":change(self.volume_change.as_deref())?,
          "feesUsd":window(self.fees.as_deref())?,"feesChangePercent":change(self.fees_change.as_deref())?,
          "feeAprPercent":window(self.apr.as_deref())?,"feeAprChangePercent":change(self.apr_change.as_deref())?,
          "trend":trend,"sources":{"figures":self.sources.figures,"supply":{
            "method":if solana {"spl-mint-supply"} else {"erc20-total-supply"},"exclusions":self.sources.exclusions}}
        }))
    }
}

type StoredCensus = (Option<i32>, i64);
type Census = (i32, u64);
type StoredCensusWithBreakdown = (Option<i32>, i64, Option<String>, Option<String>);

fn admit_census(stored: Option<StoredCensus>, now: u64) -> Result<Option<Census>, ReadError> {
    let Some((Some(count), at)) = stored else {
        return Ok(None);
    };
    let at = nonnegative_integer(at)?;
    if count < 0 {
        return Err(ReadError::InvalidOutput);
    }
    if at > now {
        return Err(ReadError::Unavailable);
    }
    Ok(Some((count, at)))
}

fn page_watermark(
    rows: impl Iterator<Item = i64>,
    census: Option<Census>,
) -> Result<u64, ReadError> {
    // This cursor has no directory-generation identity. A positive count cannot certify that an
    // empty continuation is the end of the same directory seen on the preceding request.
    let mut oldest = None;
    for at in rows {
        let at = nonnegative_integer(at)?;
        oldest = Some(oldest.map_or(at, |old: u64| old.min(at)));
    }
    let oldest = oldest.ok_or(ReadError::Unavailable)?;
    match census {
        Some((0, _)) => Err(ReadError::Unavailable),
        Some((_, at)) => Ok(oldest.min(at)),
        None => Ok(oldest),
    }
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    extract::RawQuery(raw): extract::RawQuery,
) -> Response {
    answer(
        async { list(&state.store, parse_query(raw)?).await },
        "Pool data unavailable",
    )
    .await
}
async fn list(store: &Store, query: Query) -> Result<Value, ReadError> {
    let take = i64::try_from(query.limit + 1).map_err(|_| ReadError::InvalidPoolQuery)?;
    let value = query.continuation.as_ref().and_then(|c| c.value.as_deref());
    let id = query.continuation.as_ref().map(|c| c.id);
    let filtered = query.hooked || !query.protocols.is_empty();
    let multiple_chains = query.chains.len() > 1;
    let chain_scope = query.chain_scope.as_deref();
    let sort_key = query.sort.sql_key();
    let protocol_scope = query.protocol_scope.as_deref();
    let census_read = match (query.hooked, protocol_scope) {
        (true, None) => HOOK_CENSUS,
        (false, Some(_)) => PROTOCOL_CENSUS,
        (false, None) => CENSUS,
        (true, Some(_)) => return Err(ReadError::UnsupportedScope),
    };
    let (rows, census): (Vec<String>, Vec<StoredCensusWithBreakdown>) = match store {
        Store::Sqlx(pool) => {
            let mut tx = read_transaction(pool).await?;
            sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
            let rows = sqlx::query_scalar(READ)
                .bind(&query.timeframe)
                .bind(chain_scope)
                .bind(query.asc)
                .bind(value)
                .bind(id)
                .bind(take)
                .bind(query.hooked)
                .bind(protocol_scope)
                .bind(sort_key)
                .fetch_all(&mut *tx)
                .await?;
            let mut census_query =
                sqlx::query_as::<_, StoredCensusWithBreakdown>(census_read).bind(chain_scope);
            if let Some(protocol) = protocol_scope {
                census_query = census_query.bind(protocol);
            }
            let census = census_query.fetch_all(&mut *tx).await?;
            tx.commit().await?;
            (rows, census)
        }
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => {
            let mut client = reader.client.lock().await;
            let tx = reader.transaction(&mut client).await?;
            tx.batch_execute(REFUSE_FILTERING).await?;
            let rows = tx
                .query(
                    READ,
                    &[
                        &query.timeframe,
                        &chain_scope,
                        &query.asc,
                        &value,
                        &id,
                        &take,
                        &query.hooked,
                        &protocol_scope,
                        &sort_key,
                    ],
                )
                .await?
                .into_iter()
                .map(|r| r.try_get(0))
                .collect::<Result<_, _>>()?;
            let count = match protocol_scope {
                Some(protocol) => tx.query(census_read, &[&chain_scope, &protocol]).await?,
                None => tx.query(census_read, &[&chain_scope]).await?,
            };
            let census = count
                .iter()
                .map(|r| -> Result<StoredCensusWithBreakdown, ReadError> {
                    Ok((r.try_get(0)?, r.try_get(1)?, r.try_get(2)?, r.try_get(3)?))
                })
                .collect::<Result<_, _>>()?;
            tx.commit().await?;
            (rows, census)
        }
    };
    let mut rows = rows
        .iter()
        .map(|s| serde_json::from_str::<Row>(s).map_err(|_| ReadError::InvalidOutput))
        .collect::<Result<Vec<_>, _>>()?;
    if rows.len() > query.limit + 1 || rows.iter().any(|r| r.pool_id <= 0) {
        return Err(ReadError::InvalidOutput);
    }
    let fresh = Freshness::new(unix_seconds()?, MARKET_STALE_SECONDS)?;
    let by_chain = census
        .iter()
        .map(|entry| (entry.3.as_deref(), entry))
        .collect::<BTreeMap<_, _>>();
    if by_chain.len() != census.len()
        || rows.iter().any(|row| {
            (!query.chains.is_empty() && !query.chains.contains(&row.caip2.as_str()))
                || (query.hooked && row.hook.is_none())
                || (!query.protocols.is_empty()
                    && !query.protocols.contains(&row.protocol.as_str()))
        })
    {
        return Err(ReadError::Unavailable);
    }
    let scopes = if query.chains.is_empty() {
        vec![None]
    } else {
        query.chains.iter().copied().map(Some).collect()
    };
    let complete_first_page = query.continuation.is_none() && rows.len() <= query.limit;
    let mut oldest_census = None;
    let mut single_census = None;
    for scope in scopes {
        let entry = by_chain.get(&scope);
        let admitted = admit_census(entry.map(|(count, at, _, _)| (*count, *at)), fresh.now)?;
        let relevant = || {
            rows.iter()
                .filter(|row| scope.is_none_or(|chain| row.caip2 == chain))
        };
        if filtered || multiple_chains {
            let (count, _) = admitted.ok_or(ReadError::Unavailable)?;
            let count = usize::try_from(count).map_err(|_| ReadError::InvalidOutput)?;
            let seen = relevant().count();
            if seen > count || (complete_first_page && seen != count) {
                return Err(ReadError::Unavailable);
            }
        }
        if !query.protocols.is_empty() {
            let stored: BTreeMap<String, usize> = serde_json::from_str(
                entry
                    .and_then(|(_, _, counts, _)| counts.as_deref())
                    .ok_or(ReadError::Unavailable)?,
            )
            .map_err(|_| ReadError::Unavailable)?;
            let mut seen = BTreeMap::<&str, usize>::new();
            for row in relevant() {
                *seen.entry(row.protocol.as_str()).or_default() += 1;
            }
            for id in &query.protocols {
                let expected = *stored.get(*id).ok_or(ReadError::Unavailable)?;
                let actual = seen.get(id).copied().unwrap_or_default();
                if actual > expected || (complete_first_page && actual != expected) {
                    return Err(ReadError::Unavailable);
                }
            }
        }
        if let Some((_, at)) = admitted {
            oldest_census = Some(oldest_census.map_or(at, |old: u64| old.min(at)));
        }
        if !multiple_chains {
            single_census = admitted;
        }
    }
    let more = rows.len() > query.limit;
    rows.truncate(query.limit);
    let mut as_of = page_watermark(rows.iter().map(|r| r.as_of), single_census)?;
    if let Some(at) = oldest_census {
        as_of = as_of.min(at);
    }
    for row in rows.iter().filter(|r| r.sort_key.is_some()) {
        let rank_at = if query.sort.uses_window() {
            row.window_at.ok_or(ReadError::InvalidOutput)?
        } else {
            row.as_of
        };
        let rank_at = nonnegative_integer(rank_at)?;
        if rank_at > fresh.now || row.future_rank {
            return Err(ReadError::Unavailable);
        }
        as_of = as_of.min(rank_at);
    }
    let items = rows
        .iter()
        .map(|r| r.wire(fresh))
        .collect::<Result<Vec<_>, _>>()?;
    let next_cursor = if more {
        let last = rows.last().ok_or(ReadError::InvalidOutput)?;
        let value = last.sort_key.as_deref().map(decimal).transpose()?;
        let body = Continuation {
            version: if multiple_chains {
                4
            } else if query.protocols.len() > 1 {
                3
            } else {
                2
            },
            chain: query.chain_scope,
            timeframe: query.timeframe,
            asc: query.asc,
            value,
            sort: Some(query.sort),
            hooked: query.hooked.then_some(true),
            protocol: query.protocol_scope,
            id: last.pool_id,
        };
        let buf = serde_json::to_vec(&body).map_err(|_| ReadError::InvalidOutput)?;
        Some(URL_SAFE_NO_PAD.encode(buf))
    } else {
        None
    };
    Ok(
        json!({"items":items,"nextCursor":next_cursor,"truncated":false,"total":if filtered || multiple_chains {None} else {single_census.map(|(count, _)| count)},"asOf":as_of}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_page_is_not_certified_by_any_current_count() {
        for census in [None, Some((0, 10)), Some((4, 10))] {
            assert_eq!(
                page_watermark(std::iter::empty(), census),
                Err(ReadError::Unavailable)
            );
        }
        assert_eq!(
            page_watermark([15].into_iter(), Some((0, 10))),
            Err(ReadError::Unavailable)
        );
    }

    #[test]
    fn reports_the_oldest_source_without_substituting_the_request_clock() {
        assert_eq!(admit_census(Some((Some(4), 19)), 20), Ok(Some((4, 19))));
        assert_eq!(
            admit_census(Some((Some(4), 21)), 20),
            Err(ReadError::Unavailable)
        );
        assert_eq!(
            admit_census(Some((Some(4), -1)), 20),
            Err(ReadError::InvalidOutput)
        );
        assert_eq!(admit_census(Some((None, 10)), 20), Ok(None));
        assert_eq!(page_watermark([20, 18].into_iter(), None), Ok(18));
        assert_eq!(page_watermark([20, 18].into_iter(), Some((4, 16))), Ok(16));
        assert_eq!(page_watermark([20, 18].into_iter(), Some((4, 19))), Ok(18));
    }

    #[test]
    fn fees_and_apr_cursors_remain_scoped_to_their_own_stored_figure() {
        for (sort, other) in [(Sort::Fees, Sort::Apr), (Sort::Apr, Sort::Fees)] {
            let cursor = Continuation {
                version: 2,
                chain: None,
                timeframe: "4h".to_owned(),
                asc: false,
                value: Some("20.00000000000000000001".to_owned()),
                sort: Some(sort),
                hooked: None,
                protocol: None,
                id: 42,
            };
            let token = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).unwrap());
            let input = format!("sort={}&timeframe=4h&cursor={token}", sort.sql_key());
            let query = parse_query(Some(input)).unwrap();
            assert_eq!(query.sort, sort);
            assert_eq!(query.continuation.unwrap().value, cursor.value);
            let wrong = format!("sort={}&timeframe=4h&cursor={token}", other.sql_key());
            assert!(matches!(
                parse_query(Some(wrong)),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
    }

    #[test]
    fn card_rank_cursors_bind_each_exact_wire_sort() {
        for (value, sort) in [
            ("price", Sort::Price),
            ("fdv", Sort::Fdv),
            ("marketCap", Sort::MarketCap),
            ("age", Sort::Age),
        ] {
            let parsed = parse_query(Some(format!("sort={value}"))).unwrap();
            assert_eq!(parsed.sort, sort);
            assert!(!parsed.sort.uses_window());
            assert_eq!(serde_json::to_value(sort).unwrap(), value);
        }
    }

    #[test]
    fn multi_chain_cursor_binds_both_sets_without_order_sensitivity() {
        let query = parse_query(Some("chain=bsc,arc&protocols=uniswap,pancake".into())).unwrap();
        let cursor = Continuation {
            version: 4,
            chain: query.chain_scope,
            timeframe: "1d".to_owned(),
            asc: false,
            value: Some("0".to_owned()),
            sort: Some(Sort::Tvl),
            hooked: None,
            protocol: query.protocol_scope,
            id: 7,
        };
        let wire = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).unwrap());
        let equivalent = format!("chain=arc,bsc&protocols=pancake,uniswap&cursor={wire}");
        assert!(parse_query(Some(equivalent)).is_ok());
        for scope in [
            "chain=arc&protocols=pancake,uniswap",
            "chain=arc,bsc&protocols=pancake",
            "chain=arc,bsc&protocols=pancake,uniswap&sort=volume",
        ] {
            assert!(matches!(
                parse_query(Some(format!("{scope}&cursor={wire}"))),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
    }

    #[test]
    fn protocol_unions_canonicalize_only_valid_disjoint_scope() {
        let query = parse_query(Some("protocols=uniswap,pancake".to_owned())).unwrap();
        assert_eq!(query.protocols, ["pancake", "uniswap"]);
        for invalid in ["uniswap,uniswap", "uniswap,", "uniswap,unknown"] {
            assert!(matches!(
                parse_query(Some(format!("protocols={invalid}"))),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
        for version in [2, 3] {
            let cursor = Continuation {
                version,
                chain: None,
                timeframe: "1d".to_owned(),
                asc: false,
                value: None,
                sort: Some(Sort::Tvl),
                hooked: None,
                protocol: query.protocol_scope.clone(),
                id: 7,
            };
            let wire = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).unwrap());
            let same = format!("protocols=pancake,uniswap&cursor={wire}");
            assert_eq!(parse_query(Some(same)).is_ok(), version == 3);
            let subset = format!("protocols=pancake&cursor={wire}");
            assert!(matches!(
                parse_query(Some(subset)),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
    }

    #[test]
    fn phase_one_refuses_unported_scopes_and_opaque_cursor_mismatch() {
        for input in ["protocols=uniswap&hasHook=true", "minTvlUsd=10"] {
            assert!(matches!(
                parse_query(Some(input.into())),
                Err(ReadError::UnsupportedScope)
            ));
        }
        for input in [
            "sort=unknown",
            "timeframe=2h",
            "chain=base,unknown",
            "chain=base,base",
            "chain=base,",
            "tab=top",
            "limit=0",
            "chain=base&chain=bsc",
            "hasHook=false",
        ] {
            assert!(matches!(
                parse_query(Some(input.into())),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
        let cursor = Continuation {
            version: 1,
            chain: Some("eip155:8453".to_owned()),
            timeframe: "1d".to_owned(),
            asc: false,
            value: None,
            sort: None,
            hooked: None,
            protocol: None,
            id: 42,
        };
        let encoded = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).unwrap());
        let query = parse_query(Some(format!("chain=base&cursor={encoded}"))).unwrap();
        assert_eq!(query.continuation.unwrap().id, 42);
        assert!(matches!(
            parse_query(Some(format!("chain=base&sort=volume&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)
        ));
        let volume = Continuation {
            version: 2,
            sort: Some(Sort::Volume),
            value: Some("123456789.00000000000001".to_owned()),
            ..cursor
        };
        let volume_cursor = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&volume).unwrap());
        assert_eq!(
            parse_query(Some(format!(
                "chain=base&sort=volume&cursor={volume_cursor}"
            )))
            .unwrap()
            .continuation
            .unwrap()
            .value,
            volume.value
        );
        for scope in [
            "chain=base",
            "chain=bsc&sort=volume",
            "chain=base&sort=volume&timeframe=4h",
        ] {
            assert!(matches!(
                parse_query(Some(format!("{scope}&cursor={volume_cursor}"))),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
        let legacy = URL_SAFE_NO_PAD.encode(br#"{"version":1,"chain":"eip155:8453","timeframe":"1d","asc":false,"tvl":"10.25","id":42}"#);
        assert_eq!(
            parse_query(Some(format!("chain=base&cursor={legacy}")))
                .unwrap()
                .continuation
                .unwrap()
                .value
                .as_deref(),
            Some("10.25")
        );
        assert!(parse_query(Some("hasHook=true".into())).unwrap().hooked);
        assert_eq!(
            parse_query(Some("protocols=uniswap".into()))
                .unwrap()
                .protocols,
            ["uniswap"]
        );
        assert!(matches!(
            parse_query(Some("protocols=unknown".into())),
            Err(ReadError::InvalidPoolQuery)
        ));
        assert!(matches!(
            parse_query(Some(format!(
                "chain=base&protocols=uniswap&cursor={encoded}"
            ))),
            Err(ReadError::InvalidPoolQuery)
        ));
        assert!(matches!(
            parse_query(Some(format!("chain=base&hasHook=true&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)
        ));
        assert!(matches!(
            parse_query(Some(format!("chain=base&direction=asc&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)
        ));
    }
}
