use postgres::{Error, GenericClient, Row};

pub fn read_enabled_chains(db: &mut impl GenericClient) -> Result<Vec<String>, Error> {
    db.query(
        "SELECT caip2 FROM network.chains WHERE enabled ORDER BY chain_no",
        &[],
    )?
    .iter()
    .map(|r| r.try_get(0))
    .collect()
}

pub fn read_pool_targets(db: &mut impl GenericClient, pool_ids: &[i64]) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT p.pool_id::text AS pool_id, p.deployment_id, c.caip2, pr.slug AS protocol, v.slug AS variant,
      encode(p.pool_ref, 'hex') AS pool_ref, encode(t0.address, 'hex') AS token0, encode(t1.address, 'hex') AS token1
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    JOIN dex.variants v USING (variant_id)
    JOIN dex.protocols pr USING (protocol_id)
    JOIN asset.tokens t0 ON t0.token_id = p.token0_id
    JOIN asset.tokens t1 ON t1.token_id = p.token1_id
    WHERE p.pool_id = ANY($1::bigint[])"#, &[&pool_ids])
}

pub fn read_uncovered_pools(
    db: &mut impl GenericClient,
    pool_ids: &[i64],
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT p.pool_id::text AS pool_id, c.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
      v.pool_model, encode(p.pool_ref, 'hex') AS pool_ref
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    JOIN dex.variants v USING (variant_id)
    JOIN dex.protocols pr USING (protocol_id)
    JOIN dex.deployments d USING (deployment_id)
    WHERE p.pool_id = ANY($1::bigint[])
      AND NOT EXISTS (
        SELECT 1 FROM market.candle_coverage k WHERE k.pool_id = p.pool_id AND k.source IN ('history', 'provider'))"#, &[&pool_ids])
}

pub fn read_discover_figures(
    db: &mut impl GenericClient,
    timeframe: &str,
    pool_ids: &[i64],
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT c.pool_id::text AS pool_id, c.tvl_usd::text AS tvl, c.price_usd::text AS price, c.fdv_usd::text AS fdv,
      CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd::text END AS "marketCap",
      extract(epoch FROM c.pool_created_at)::bigint::text AS age,
      w.volume_usd::text AS volume, w.fees_usd::text AS fees, w.fee_apr::text AS apr
    FROM market.pool_cards c
    LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = $1
    WHERE c.pool_id = ANY($2::bigint[])"#, &[&timeframe,&pool_ids])
}

pub fn read_pool_depths(db: &mut impl GenericClient, pool_ids: &[i64]) -> Result<Vec<Row>, Error> {
    db.query(
        r#"SELECT * FROM market.pool_depth WHERE pool_id = ANY($1::bigint[])"#,
        &[&pool_ids],
    )
}

pub fn read_warm_pools(
    db: &mut impl GenericClient,
    after: Option<i64>,
    limit: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT pool_id::text AS pool_id, sqrt_price::text AS sqrt_price, tick, active_bin_id, liquidity::text AS liquidity,
      fee_ppb::text AS fee_ppb, revision::text AS revision
    FROM market.pool_state
    WHERE pool_id > coalesce($1::bigint,0)::bigint
    ORDER BY pool_id
    LIMIT $2"#, &[&after,&limit])
}

pub fn read_pool_fee_targets(
    db: &mut impl GenericClient,
    caip2: &str,
    protocol: &str,
    after: i64,
    before: std::time::SystemTime,
    limit: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT p.pool_id::text AS pool_id, encode(f.address, 'hex') AS factory, encode(p.pool_ref, 'hex') AS pool,
      coalesce(p.curve = 'stable', false) AS stable
    FROM market.pools p
    JOIN network.chains ch ON ch.chain_no = p.chain_no
    JOIN dex.variants v ON v.variant_id = p.variant_id
    JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
    JOIN dex.contracts f ON f.deployment_id = p.deployment_id AND f.role = 'factory'
    LEFT JOIN market.pool_fees pf ON pf.pool_id = p.pool_id
    WHERE ch.caip2 = $1 AND pr.slug = $2 AND p.family = 'reserve' AND p.fee_ppb IS NULL
      AND p.pool_id > $3::bigint AND (pf.observed_at IS NULL OR pf.observed_at < $4)
    ORDER BY p.pool_id
    LIMIT $5"#, &[&caip2,&protocol,&after,&before,&limit])
}

pub fn read_pool_risk_targets(
    db: &mut impl GenericClient,
    source: &str,
    chains: &[String],
    before: std::time::SystemTime,
    limit: i64,
) -> Result<Vec<Row>, Error> {
    db.query(
        r#"SELECT p.pool_id::text AS pool_id, c.caip2, c.vm, encode(p.pool_ref, 'hex') AS pool_ref
    FROM market.pools p
    JOIN network.chains c USING (chain_no)
    LEFT JOIN market.pool_risks r ON r.pool_id = p.pool_id AND r.source = $1
    WHERE p.status IN ('discovered', 'verified') AND c.caip2 = ANY($2::text[])
      AND (r.checked_at IS NULL OR r.checked_at < $3)
    ORDER BY r.checked_at NULLS FIRST, p.pool_id
    LIMIT $4"#,
        &[&source, &chains, &before, &limit],
    )
}

pub fn find_pool(
    db: &mut impl GenericClient,
    caip2: &str,
    protocol: &str,
    variant: &str,
    deployment: &str,
    reference: &[u8],
) -> Result<Option<Row>, Error> {
    db.query_opt(r#"SELECT p.pool_id::text AS pool_id, extract(epoch FROM p.created_on_chain_at)::bigint AS created_at
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
WHERE ch.caip2 = $1 AND pr.slug = $2 AND v.slug = $3 AND d.slug = $4 AND p.pool_ref = $5
  AND p.status IN ('discovered', 'verified')"#, &[&caip2,&protocol,&variant,&deployment,&reference])
}

pub fn topic_model(db: &mut impl GenericClient, pool: i64) -> Result<Option<Row>, Error> {
    db.query_opt(r#"SELECT pc.base_token_id = p.token0_id AS base_is_token0, t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
WHERE p.pool_id = $1"#, &[&pool])
}

pub fn usd_model(db: &mut impl GenericClient, pool: i64) -> Result<Option<Row>, Error> {
    db.query_opt(r#"SELECT pc.quote_token_id::text AS quote_token, pc.quote_token_id = p.token0_id AS quote_is_token0,
       t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
WHERE p.pool_id = $1 AND p.family = 'tick' AND pc.quote_token_id IN (p.token0_id, p.token1_id) AND t0.decimals IS NOT NULL AND t1.decimals IS NOT NULL"#, &[&pool])
}
pub fn snapshot(db: &mut postgres::Client) -> Result<postgres::Transaction<'_>, Error> {
    db.build_transaction()
        .isolation_level(postgres::IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
}

pub fn candle_low(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
    resolution: &str,
    from: i64,
    to: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT extract(epoch FROM bucket)::bigint AS bucket, basis, coverage, open::text, high::text, low::text, close::text,
volume0::text, volume1::text, volume_usd::text,
token0_open_usd::text, token0_high_usd::text, token0_low_usd::text, token0_close_usd::text,
token1_open_usd::text, token1_high_usd::text, token1_low_usd::text, token1_close_usd::text, usd_coverage, trades FROM market.candles_ltf WHERE pool_id = $1 AND resolution = $2 AND bucket >= to_timestamp($3::bigint) AND bucket < to_timestamp($4::bigint)"#, &[&pool,&resolution,&from,&to])
}

pub fn candle_high(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
    resolution: &str,
    from: i64,
    to: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT extract(epoch FROM bucket)::bigint AS bucket, basis, coverage, open::text, high::text, low::text, close::text,
volume0::text, volume1::text, volume_usd::text,
token0_open_usd::text, token0_high_usd::text, token0_low_usd::text, token0_close_usd::text,
token1_open_usd::text, token1_high_usd::text, token1_low_usd::text, token1_close_usd::text, usd_coverage, trades FROM market.candles_htf WHERE pool_id = $1 AND resolution = $2 AND bucket >= to_timestamp($3::bigint) AND bucket < to_timestamp($4::bigint)"#, &[&pool,&resolution,&from,&to])
}

pub fn candle_ranges(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
    resolution: &str,
    from: i64,
    to: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT extract(epoch FROM starts_at)::bigint AS "from", extract(epoch FROM ends_at)::bigint AS "to"
FROM market.candle_coverage
WHERE pool_id = $1 AND resolution = $2 AND ends_at > to_timestamp($3::bigint) AND starts_at < to_timestamp($4::bigint)"#, &[&pool,&resolution,&from,&to])
}

pub fn candle_earliest(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
    resolution: &str,
) -> Result<Vec<Row>, Error> {
    db.query(
        r#"SELECT extract(epoch FROM min(starts_at))::bigint AS earliest FROM market.candle_coverage
WHERE pool_id = $1 AND resolution = $2"#,
        &[&pool, &resolution],
    )
}

pub fn candle_orientation(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT pc.base_token_id = p.token0_id AS base_is_token0, bt.symbol AS base, qt.symbol AS quote,
       p.family, t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = pc.base_token_id
JOIN asset.tokens qt ON qt.token_id = pc.quote_token_id
WHERE p.pool_id = $1"#, &[&pool])
}

pub fn candle_swaps(
    db: &mut postgres::Transaction<'_>,
    pool: i64,
    from: i64,
    to: i64,
    limit: i64,
) -> Result<Vec<Row>, Error> {
    db.query(r#"SELECT floor(extract(epoch FROM block_time))::bigint AS time, sqrt_price::text AS sqrt_price, amount0::text AS amount0,
       amount1::text AS amount1
FROM market.swaps
WHERE pool_id = $1 AND block_time >= to_timestamp($2::bigint) AND block_time < to_timestamp($3::bigint) AND sqrt_price IS NOT NULL
ORDER BY block_time DESC, block_number DESC, tx_index DESC, event_index DESC
LIMIT $4"#, &[&pool,&from,&to,&limit])
}
const CARD_COLUMNS: &str = r#"c.pool_id::text AS pool_id, ch.caip2, pr.slug AS protocol, v.slug AS variant, d.slug AS deployment,
  p.pool_model, p.pool_ref, c.fee_ppb::text AS fee_ppb, c.spacing, v.family, c.has_hook, h.address AS hook,
  l.slug AS launchpad_slug, l.name AS launchpad_name, c.tags,
  extract(epoch FROM c.pool_created_at)::bigint AS pool_created_at,
  extract(epoch FROM c.token_created_at)::bigint AS token_created_at,
  c.price_usd::text AS price_usd, c.market_cap_usd::text AS market_cap_usd, c.fdv_usd::text AS fdv_usd,
  c.circulating_pct::text AS circulating_pct, c.tvl_usd::text AS tvl_usd,
  c.gaps, c.sources, extract(epoch FROM c.as_of)::bigint AS as_of,
  bt.address AS base_address, bt.symbol AS base_symbol, bt.name AS base_name, bt.logo_url AS base_logo,
  bt.decimals AS base_decimals, qt.address AS quote_address, qt.symbol AS quote_symbol, qt.name AS quote_name,
  qt.logo_url AS quote_logo, qt.decimals AS quote_decimals"#;
const CARD_JOINS: &str = r#"JOIN market.pools p ON p.pool_id = c.pool_id
  JOIN network.chains ch ON ch.chain_no = c.chain_no AND ch.enabled
  JOIN dex.deployments d ON d.deployment_id = p.deployment_id
  JOIN dex.variants v ON v.variant_id = c.variant_id
  JOIN dex.protocols pr ON pr.protocol_id = c.protocol_id
  JOIN asset.tokens bt ON bt.token_id = c.base_token_id
  JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
  LEFT JOIN dex.hooks h ON h.hook_id = p.hook_id
  LEFT JOIN asset.launchpads l ON l.launchpad_id = c.launchpad_id"#;
const WINDOW_COLUMNS: &str = r#"w.price_change_pct::text AS price_change_pct, w.volume_usd::text AS volume_usd,
  w.volume_prev_usd::text AS volume_prev_usd, w.fees_usd::text AS fees_usd, w.fees_prev_usd::text AS fees_prev_usd,
  w.tvl_usd::text AS window_tvl_usd, w.tvl_prev_usd::text AS tvl_prev_usd, w.fee_apr::text AS fee_apr,
  w.fee_apr_prev::text AS fee_apr_prev, w.trend::text[] AS trend, extract(epoch FROM w.as_of)::bigint AS window_as_of"#;
const REVIEWED_MARKET_CAP: &str =
    r#"CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd END"#;
pub enum Sort {
    Tvl,
    MarketCap,
    Fdv,
    Price,
    Age,
    Volume,
    Fees,
    Apr,
}
pub enum Figure {
    MarketCap,
    Tvl,
    Volume,
    Fees,
    Apr,
    Fee,
    Change,
    PoolMinutes,
    TokenHours,
    Spacing,
}
pub struct Page<'a> {
    pub timeframe: &'a str,
    pub chain: Option<&'a str>,
    pub protocols: Option<&'a [String]>,
    pub variants: Option<&'a [String]>,
    pub launchpads: Option<&'a [String]>,
    pub tags: &'a [String],
    pub has_hook: bool,
    pub ranges: &'a [(Figure, Option<String>, Option<String>)],
    pub sort: Sort,
    pub ascending: bool,
    pub cursor: Option<(i64, Option<&'a str>)>,
    pub limit: u32,
}
use postgres::types::ToSql;

/// Only closed sets of SQL expressions enter the statement. All values, including cursor components, are bound.
pub fn discover(db: &mut impl GenericClient, p: &Page<'_>) -> Result<Vec<Row>, Error> {
    let col = match p.sort {
        Sort::Tvl => "c.tvl_usd",
        Sort::MarketCap => REVIEWED_MARKET_CAP,
        Sort::Fdv => "c.fdv_usd",
        Sort::Price => "c.price_usd",
        Sort::Age => "c.pool_created_at",
        Sort::Volume => "w.volume_usd",
        Sort::Fees => "w.fees_usd",
        Sort::Apr => "w.fee_apr",
    };
    let (dir, cmp) = if p.ascending {
        ("ASC", ">")
    } else {
        ("DESC", "<")
    };
    let limit = i64::from(p.limit) + 1;
    let mut params: Vec<&(dyn ToSql + Sync)> = vec![&p.timeframe, &limit];
    let mut filters = vec![];
    for (expr, value) in [
        ("pr.slug", &p.protocols),
        ("v.slug", &p.variants),
        ("l.slug", &p.launchpads),
    ] {
        if value.is_some() {
            params.push(value);
            filters.push(format!("{expr} = ANY(${}::text[])", params.len()));
        }
    }
    if !p.tags.is_empty() {
        params.push(&p.tags);
        filters.push(format!("c.tags @> ${}::text[]", params.len()));
    }
    if p.chain.is_some() {
        params.push(&p.chain);
        filters.push(format!("ch.caip2 = ${}", params.len()));
    }
    if p.has_hook {
        filters.push("c.has_hook".into());
    }
    for (figure, min, max) in p.ranges {
        let expr = match figure {
            Figure::MarketCap => REVIEWED_MARKET_CAP,
            Figure::Tvl => "c.tvl_usd",
            Figure::Volume => "w.volume_usd",
            Figure::Fees => "w.fees_usd",
            Figure::Apr => "w.fee_apr",
            Figure::Fee => "c.fee_ppb::numeric / 10000000",
            Figure::Change => "w.price_change_pct",
            Figure::PoolMinutes => "extract(epoch FROM now()-c.pool_created_at)/60",
            Figure::TokenHours => "extract(epoch FROM now()-c.token_created_at)/3600",
            Figure::Spacing => "c.spacing",
        };
        for (op, v) in [(">=", min), ("<=", max)] {
            if let Some(value) = v {
                params.push(value);
                filters.push(format!("{expr} {op} ${}::text::numeric", params.len()));
            }
        }
    }
    if let Some((id, value)) = &p.cursor {
        params.push(id);
        let after = format!("c.pool_id > ${}", params.len());
        filters.push(if let Some(at) = value {
            params.push(at);
            let ty = if matches!(p.sort, Sort::Age) {
                "timestamptz"
            } else {
                "numeric"
            };
            let val = format!("${}::text::{ty}", params.len());
            format!("({col} {cmp} {val} OR ({col} = {val} AND {after}) OR {col} IS NULL)")
        } else {
            format!("({col} IS NULL AND {after})")
        });
    }
    let cond = if filters.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", filters.join(" AND "))
    };
    db.query(&format!("SELECT {CARD_COLUMNS}, {WINDOW_COLUMNS}, {col}::text AS sort_value FROM market.pool_cards c {CARD_JOINS}
 LEFT JOIN market.pool_windows w ON w.pool_id=c.pool_id AND w.timeframe=$1
 {cond} ORDER BY {col} {dir} NULLS LAST,c.pool_id LIMIT $2"),&params)
}
/// The caller resolves chain addresses and normalizes text at the API boundary.
pub enum Search<'a> {
    Deepest,
    Address(&'a [u8]),
    Symbol(&'a str),
    Pair(&'a str, &'a str),
}
pub fn search(
    db: &mut impl GenericClient,
    term: Search<'_>,
    limit: i64,
) -> Result<Vec<Row>, Error> {
    let prefix = |s: &str| {
        format!(
            "{}%",
            s.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        )
    };
    let mut args: Vec<&(dyn ToSql + Sync)> = vec![&limit];
    let (a, b, c);
    let (matched, rank, cond) = match &term {
        Search::Deepest => ("'pair'", "", "true"),
        Search::Address(addr) => {
            args.push(addr);
            (
                "CASE WHEN p.pool_ref=$2 THEN 'pool' ELSE 'token' END",
                "CASE WHEN p.pool_ref=$2 THEN 0 ELSE 1 END,",
                "(p.pool_ref=$2 OR bt.address=$2 OR qt.address=$2)",
            )
        }
        Search::Pair(x, y) => {
            a = prefix(x);
            b = prefix(y);
            args.push(&a);
            args.push(&b);
            ("'pair'", "", "bt.symbol ILIKE $2 AND qt.symbol ILIKE $3")
        }
        Search::Symbol(x) => {
            a = x.to_lowercase();
            b = prefix(x);
            c = format!("%{b}");
            args.push(&a);
            args.push(&b);
            args.push(&c);
            (
                "'pair'",
                "CASE WHEN lower(bt.symbol)=$2 THEN 0 WHEN bt.symbol ILIKE $3 THEN 1 WHEN lower(qt.symbol)=$2 OR qt.symbol ILIKE $3 THEN 2 ELSE 3 END,",
                "(bt.symbol ILIKE $4 OR qt.symbol ILIKE $3)",
            )
        }
    };
    db.query(&format!("SELECT {CARD_COLUMNS}, {WINDOW_COLUMNS},hw.volume_usd::text AS hour_volume_usd,extract(epoch FROM hw.as_of)::bigint AS hour_as_of,{matched} AS matched FROM market.pool_cards c {CARD_JOINS}
 LEFT JOIN market.pool_windows w ON w.pool_id=c.pool_id AND w.timeframe='1d'
 LEFT JOIN market.pool_windows hw ON hw.pool_id=c.pool_id AND hw.timeframe='1h'
 WHERE {cond} AND bt.symbol IS NOT NULL AND bt.name IS NOT NULL AND bt.decimals IS NOT NULL
 AND qt.symbol IS NOT NULL AND qt.name IS NOT NULL AND qt.decimals IS NOT NULL
 ORDER BY {rank} c.tvl_usd DESC NULLS LAST,c.pool_id LIMIT $1"),&args)
}
