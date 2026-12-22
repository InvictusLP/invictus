use std::collections::{BTreeMap, BTreeSet};
use axum::{extract, response::Response};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError, State, Store, answer, chain_id, read_transaction, unix_seconds,
    facets::PROTOCOLS,
    measurement::{Freshness, bounded_text, decimal, nonnegative_integer, unavailable},
};

const READ: &str = include_str!("pools.sql");
const CENSUS: &str = "SELECT d.total FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no) WHERE d.tab='all' AND c.caip2 IS NOT DISTINCT FROM $1::text";
// For a filtered empty page, require the producer's positive hook-census witness, not all pools.
const HOOK_CENSUS: &str = "
 SELECT CASE WHEN jsonb_typeof(d.facets->'hooked') = 'number'
     AND (d.facets->>'hooked') ~ '^(0|[1-9][0-9]{0,9})$'
   THEN CASE WHEN (d.facets->>'hooked')::bigint <= d.total
      THEN (d.facets->>'hooked')::integer END END
 FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no)
 WHERE d.tab='all' AND c.caip2 IS NOT DISTINCT FROM $1::text";
const PROTOCOL_CENSUS: &str = "
 SELECT CASE WHEN jsonb_typeof(d.facets->'protocols'->$2::text) = 'number'
     AND (d.facets->'protocols'->>$2::text) ~ '^(0|[1-9][0-9]{0,9})$'
   THEN CASE WHEN (d.facets->'protocols'->>$2::text)::bigint <= d.total
      THEN (d.facets->'protocols'->>$2::text)::integer END END
 FROM market.directory_counts d LEFT JOIN network.chains c USING (chain_no)
 WHERE d.tab='all' AND c.caip2 IS NOT DISTINCT FROM $1::text";
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
const MARKET_STALE_SECONDS: u64 = 900; // Pinned apps/api/src/settings.ts: api.market default.

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Continuation {
    version: u8,
    chain: Option<String>,
    timeframe: String,
    asc: bool,
    tvl: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hooked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    protocol: Option<String>,
    id: i64,
}

struct Query {
    chain: Option<&'static str>,
    timeframe: String,
    asc: bool,
    limit: usize,
    hooked: bool,
    protocol: Option<&'static str>,
    continuation: Option<Continuation>,
}

fn parse_query(raw: Option<String>) -> Result<Query, ReadError> {
    let raw = raw.as_deref().unwrap_or_default();
    if raw.len() > 4096 {
        return Err(ReadError::InvalidPoolQuery);
    }
    let mut seen = BTreeSet::new();
    let mut chain = None;
    let mut timeframe = "1d".to_owned();
    let mut asc = false;
    let mut hooked = false;
    let mut protocol = None;
    let mut limit = 25;
    let mut token = None;
    for (name, value) in url::form_urlencoded::parse(raw.as_bytes()) {
        if !seen.insert(name.to_string()) {
            return Err(ReadError::InvalidPoolQuery);
        }
        match name.as_ref() {
            "tab" if value == "all" => {}
            "sort" if value == "tvl" => {}
            "sort" if matches!(value.as_ref(), "volume"|"fees"|"apr"|"price"|"marketCap"|"fdv"|"age") =>
                return Err(ReadError::UnsupportedScope),
            "protocols" => {
                let mut values = value.split(',');
                let first = values.next().ok_or(ReadError::InvalidPoolQuery)?;
                protocol = Some(PROTOCOLS.into_iter().find(|id| *id == first)
                    .ok_or(ReadError::InvalidPoolQuery)?);
                let rest: Vec<_> = values.collect();
                if rest.len() > 31 || rest.iter().any(|id| !PROTOCOLS.contains(id)) {
                    return Err(ReadError::InvalidPoolQuery);
                }
                if !rest.is_empty() {
                    return Err(ReadError::UnsupportedScope);
                }
            }
            "hasHook" if value == "true" => hooked = true,
            "hasHook" => return Err(ReadError::InvalidPoolQuery),
            "chain" => chain = Some(chain_id(&value).ok_or(ReadError::InvalidPoolQuery)?),
            "timeframe" if matches!(value.as_ref(),"5m"|"15m"|"30m"|"1h"|"4h"|"1d") =>
                timeframe = value.into_owned(),
            "direction" if value == "asc" || value == "desc" => asc = value == "asc",
            "limit" => limit = value.parse::<usize>().ok().filter(|v| (1..=100).contains(v))
                .ok_or(ReadError::InvalidPoolQuery)?,
            "cursor" if value.len() <= 512 => token = Some(value.into_owned()),
            "tab" | "sort" | "timeframe" | "direction" | "cursor" => return Err(ReadError::InvalidPoolQuery),
            _ => return Err(ReadError::UnsupportedScope),
        }
    }
    if hooked && protocol.is_some() {
        // The separate Hook and protocol censuses do not establish their intersection.
        return Err(ReadError::UnsupportedScope);
    }
    let continuation = token.as_deref().map(|token| {
        let bytes = URL_SAFE_NO_PAD.decode(token).map_err(|_| ReadError::InvalidPoolQuery)?;
        let c: Continuation = serde_json::from_slice(&bytes).map_err(|_| ReadError::InvalidPoolQuery)?;
        if c.version != 1 || c.chain.as_deref() != chain || c.timeframe != timeframe || c.asc != asc
            || c.hooked != hooked.then_some(true)
            || c.protocol.as_deref() != protocol
            || c.id <= 0 || c.tvl.as_deref().is_some_and(|v| decimal(v).is_err()) {
            return Err(ReadError::InvalidPoolQuery);
        }
        Ok(c)
    }).transpose()?;
    Ok(Query { chain, timeframe, asc, limit, hooked, protocol, continuation })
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
    s.len() == chars && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn address(hex: &str, bytes: usize, solana: bool) -> Result<String, ReadError> {
    if !lowercase_hex(hex, bytes * 2) {
        return Err(ReadError::InvalidOutput);
    }
    if !solana {
        return Ok(format!("0x{hex}"));
    }
    let decoded = (0..hex.len()).step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16))
        .collect::<Result<Vec<_>,_>>().map_err(|_| ReadError::InvalidOutput)?;
    Ok(bs58::encode(decoded).into_string())
}

fn registry_slug(s: &str, max: usize) -> Result<(), ReadError> {
    bounded_text(s, max)?;
    let leading = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    if !s.bytes().next().is_some_and(leading) || !s.bytes().all(|c| leading(c) || b"._-".contains(&c)) {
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
        let address = self.address.as_deref()
            .map(|value| address(value, if solana {32} else {20}, solana)).transpose()?;
        let logo = self.logo.as_deref().filter(|logo| lowercase_hex(logo, 64));
        Ok(json!({"chain":chain,"address":address,"symbol":self.symbol,"name":self.name,
            "logo":logo,"decimals":self.decimals}))
    }
}

impl Row {
    fn wire(&self, fresh: Freshness) -> Result<Value, ReadError> {
        // The authoritative managed projector/fence is not yet wired to this read cohort.
        if self.managed {
            return Err(ReadError::Unavailable);
        }
        let chain = super::CHAINS.iter().find_map(|&(name,id)| (id == self.caip2).then_some(name))
            .ok_or(ReadError::UnknownChain)?;
        let solana = chain == "solana";
        registry_slug(&self.protocol, 32)?;
        registry_slug(&self.variant, 32)?;
        registry_slug(&self.deployment, 64)?;
        let (kind,size) = match (solana,self.pool_model.as_str()) {
            (true, "account") => ("account",32),
            (false,"singleton") => ("id",32),
            (false,"contract") if self.pool_ref.bytes().any(|b| b != b'0') => ("address",20),
            _ => return Err(ReadError::InvalidOutput),
        };
        if self.tags.len() > 4 || self.tags.iter().any(|t| !matches!(t.as_str(),"new"|"dynamic-fee"|"rwa"))
            || self.sources.figures.len() > 64 {
            return Err(ReadError::InvalidOutput);
        }
        for (name, stamp) in &self.sources.figures {
            bounded_text(name, 40)?;
            bounded_text(&stamp.source,40)?;
            nonnegative_integer(stamp.observed_at)?;
        }
        if let Some(exclusions) = self.sources.exclusions.as_deref() {
            bounded_text(exclusions,64)?;
        }
        let number = |value: Option<&str>, at: Option<i64>, reason: &str| match (value, at) {
            (Some(v),Some(at)) => fresh.seen(decimal(v)?, at, false),
            _ => unavailable(reason),
        };
        let card = |v: Option<&str>, name: &str|
            number(v, Some(self.as_of), self.gaps.get(name).map_or("not computed yet", String::as_str));
        let window = |v: Option<&str>| number(v, self.window_at, "no figure for this timeframe");
        let change = |v: Option<&str>| number(v, self.window_at, "no earlier figure to compare");
        let supply = |v: Option<&str>, name: &str| if self.sources.exclusions.is_some() {
            card(v,name)
        } else { unavailable("circulating supply is not reviewed yet") };
        let created = |v: Option<i64>, reason: &str| match v {
            Some(v) => fresh.seen(nonnegative_integer(v)?, self.as_of, false),
            None => unavailable(reason),
        };
        let trend = match (self.trend.as_ref(), self.window_at) {
            (Some(v), Some(at)) if (2..=64).contains(&v.len()) => fresh.seen(
                v.iter().map(|x| decimal(x)).collect::<Result<Vec<_>,_>>()?, at, false)?,
            (Some(v), _) if v.len() > 64 => return Err(ReadError::InvalidOutput),
            _ => unavailable("no price trend for this timeframe")?,
        };
        let spacing = match (self.spacing,self.family.as_str()) {
            (Some(n),kind @ ("tick"|"bin")) if n > 0 =>
                json!({"kind":if kind=="tick" {"tick-spacing"} else {"bin-step"},"value":n}),
            (Some(_),"tick"|"bin") => return Err(ReadError::InvalidOutput),
            _ => Value::Null,
        };
        let launchpad = match (&self.launchpad_slug,&self.launchpad_name) {
            (Some(id),Some(name)) => {
                bounded_text(id,32)?; bounded_text(name,64)?;
                json!({"id":id,"name":name})
            }
            (None,None) => Value::Null,
            _ => return Err(ReadError::InvalidOutput),
        };
        let hook = self.hook.as_deref().map(|h| address(h,20,false).map(|address| json!({"address":address})))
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

fn validate_empty_census(is_empty: bool, continued: bool, census: Option<i32>) -> Result<(), ReadError> {
    // Counts do not carry finalized coverage. A stored zero cannot prove an empty scope,
    // including when an earlier page provided a cursor. Do not expose contradictory totals.
    if census == Some(0) || (is_empty && !(continued && census.is_some_and(|count| count > 0))) {
        return Err(ReadError::Unavailable);
    }
    Ok(())
}

pub(super) async fn handle(extract::State(state): extract::State<State>, extract::RawQuery(raw): extract::RawQuery) -> Response {
    answer(async { list(&state.store,parse_query(raw)?).await }, "Pool data unavailable").await
}
async fn list(store: &Store, query: Query) -> Result<Value, ReadError> {
    let take = i64::try_from(query.limit + 1).map_err(|_| ReadError::InvalidPoolQuery)?;
    let value = query.continuation.as_ref().and_then(|c| c.tvl.as_deref());
    let id = query.continuation.as_ref().map(|c| c.id);
    let filtered = query.hooked || query.protocol.is_some();
    let census_read = match (query.hooked, query.protocol) {
        (true, None) => HOOK_CENSUS,
        (false, Some(_)) => PROTOCOL_CENSUS,
        (false, None) => CENSUS,
        (true, Some(_)) => return Err(ReadError::UnsupportedScope),
    };
    let (rows,census):(Vec<String>, Option<i32>) = match store {
        Store::Sqlx(pool) => {
            let mut tx = read_transaction(pool).await?;
            sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
            let rows = sqlx::query_scalar(READ).bind(&query.timeframe).bind(query.chain)
                .bind(query.asc).bind(value).bind(id).bind(take).bind(query.hooked).bind(query.protocol).fetch_all(&mut *tx).await?;
            let mut census_query = sqlx::query_scalar::<_, Option<i32>>(census_read).bind(query.chain);
            if let Some(protocol) = query.protocol {
                census_query = census_query.bind(protocol);
            }
            let census = census_query.fetch_optional(&mut *tx).await?.flatten();
            tx.commit().await?;
            (rows,census)
        }
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => {
            let mut client = reader.client.lock().await;
            let tx = reader.transaction(&mut client).await?;
            tx.batch_execute(REFUSE_FILTERING).await?;
            let rows = tx.query(READ,&[&query.timeframe,&query.chain,&query.asc,&value,&id,&take,&query.hooked,&query.protocol]).await?
                .into_iter().map(|r|r.try_get(0)).collect::<Result<_,_>>()?;
            let count = match query.protocol {
                Some(protocol) => tx.query_opt(census_read,&[&query.chain,&protocol]).await?,
                None => tx.query_opt(census_read,&[&query.chain]).await?,
            };
            let census = count.map(|r| r.try_get::<_, Option<i32>>(0)).transpose()?.flatten();
            tx.commit().await?;
            (rows,census)
        }
    };
    let mut rows = rows.iter().map(|s| serde_json::from_str::<Row>(s).map_err(|_| ReadError::InvalidOutput))
        .collect::<Result<Vec<_>,_>>()?;
    if rows.len() > query.limit + 1 || rows.iter().any(|r| r.pool_id <= 0) || census.is_some_and(|n| n < 0) {
        return Err(ReadError::InvalidOutput);
    }
    if filtered {
        let count = usize::try_from(census.ok_or(ReadError::Unavailable)?)
            .map_err(|_| ReadError::InvalidOutput)?;
        if count < rows.len() || (query.continuation.is_none() && rows.len() <= query.limit && count != rows.len())
            || rows.iter().any(|r| (query.hooked && r.hook.is_none())
                || query.protocol.is_some_and(|protocol| protocol != r.protocol.as_str()))
        {
            return Err(ReadError::Unavailable);
        }
    }
    validate_empty_census(rows.is_empty(), query.continuation.is_some(), census)?;
    let more = rows.len() > query.limit;
    rows.truncate(query.limit);
    let fresh = Freshness::new(unix_seconds()?, MARKET_STALE_SECONDS)?;
    let as_of = rows.iter().map(|r| nonnegative_integer(r.as_of)).collect::<Result<Vec<_>,_>>()?
        .into_iter().min().unwrap_or(fresh.now);
    let items = rows.iter().map(|r| r.wire(fresh)).collect::<Result<Vec<_>,_>>()?;
    let next_cursor = if more {
        let last = rows.last().ok_or(ReadError::InvalidOutput)?;
        let body = Continuation { version:1, chain:query.chain.map(str::to_owned), timeframe:query.timeframe,
            asc:query.asc, tvl:last.tvl.clone(), hooked:query.hooked.then_some(true), protocol:query.protocol.map(str::to_owned), id:last.pool_id };
        let buf = serde_json::to_vec(&body).map_err(|_| ReadError::InvalidOutput)?;
        Some(URL_SAFE_NO_PAD.encode(buf))
    } else { None };
    Ok(json!({"items":items,"nextCursor":next_cursor,"truncated":false,"total":if filtered {None} else {census},"asOf":as_of}))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwitnessed_zero_is_unavailable_even_on_continuation() {
        for continued in [false, true] {
            assert!(matches!(validate_empty_census(true, continued, None), Err(ReadError::Unavailable)));
            assert!(matches!(validate_empty_census(true, continued, Some(0)), Err(ReadError::Unavailable)));
            assert!(matches!(validate_empty_census(false, continued, Some(0)), Err(ReadError::Unavailable)));
        }
        assert!(matches!(validate_empty_census(true, false, Some(4)), Err(ReadError::Unavailable)));
        assert!(validate_empty_census(true, true, Some(4)).is_ok());
        assert!(validate_empty_census(false, false, None).is_ok());
    }

    #[test]
    fn phase_one_refuses_unported_scopes_and_opaque_cursor_mismatch() {
        for input in ["sort=apr", "protocols=uniswap,pancake", "protocols=uniswap&hasHook=true", "minTvlUsd=10"] {
            assert!(matches!(
                parse_query(Some(input.into())),
                Err(ReadError::UnsupportedScope)
            ));
        }
        for input in ["timeframe=2h", "chain=base,solana", "tab=top", "limit=0", "chain=base&chain=bsc", "hasHook=false"] {
            assert!(matches!(
                parse_query(Some(input.into())),
                Err(ReadError::InvalidPoolQuery)
            ));
        }
        let cursor = Continuation {
            version: 1, chain: Some("eip155:8453".to_owned()),
            timeframe: "1d".to_owned(), asc: false, tvl: None, hooked: None, protocol: None, id: 42,
        };
        let encoded = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&cursor).unwrap());
        let query = parse_query(Some(format!("chain=base&cursor={encoded}"))).unwrap();
        assert_eq!(query.continuation.unwrap().id, 42);
        assert!(parse_query(Some("hasHook=true".into())).unwrap().hooked);
        assert_eq!(parse_query(Some("protocols=uniswap".into())).unwrap().protocol, Some("uniswap"));
        assert!(matches!(parse_query(Some("protocols=unknown".into())), Err(ReadError::InvalidPoolQuery)));
        assert!(matches!(parse_query(Some(format!("chain=base&protocols=uniswap&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)));
        assert!(matches!(parse_query(Some(format!("chain=base&hasHook=true&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)));
        assert!(matches!(parse_query(Some(format!("chain=base&direction=asc&cursor={encoded}"))),
            Err(ReadError::InvalidPoolQuery)));
    }
}
