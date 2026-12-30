//! Database and guarded HTTP roles. Unsupported roles stop startup before any work is claimed.
use crate::intake::*;
use alerts::Alerts;
use queue::{Failure, Request};
use serde_json::{Value, json};

const ROLES: &[&str] = &[
    #[cfg(feature = "dispatch-executable")]
    "wallet-backfill",
    #[cfg(feature = "dispatch-executable")]
    "pool-history",
    #[cfg(feature = "dispatch-executable")]
    "pool-fee",
    #[cfg(feature = "dispatch-executable")]
    "token-metadata",
    #[cfg(feature = "dispatch-executable")]
    "token-prices",
    #[cfg(feature = "dispatch-executable")]
    "enrich",
    #[cfg(feature = "dispatch-executable")]
    "fx",
    #[cfg(feature = "dispatch-executable")]
    "sanctions",
    "position-valuation",
    "alert-range",
    "alert-account",
    "alert-digest",
    "idempotency-purge",
    "candle-repair",
];

pub struct Service {
    workers: Vec<Worker>,
    resources: Resources,
}

struct Resources {
    #[cfg(feature = "dispatch-executable")]
    http: invictus_providers::http::Client,
    #[cfg(feature = "dispatch-executable")]
    endpoints: Vec<multicall::Endpoint>,
}

struct Worker {
    kind: &'static str,
    #[cfg(feature = "dispatch-executable")]
    tokens: TokenMetadata,
    #[cfg(feature = "dispatch-executable")]
    fees: PoolFees,
    /// When prices were last worked out, in milliseconds.
    #[cfg(feature = "dispatch-executable")]
    priced: i64,
    /// When no position's history was due, in milliseconds.
    #[cfg(feature = "dispatch-executable")]
    settled: i64,
}

// queues.ts uses JOBS[kind].concurrency, independent of the batch limits inside a job.
fn concurrency(kind: &str) -> usize {
    match kind {
        "enrich" => 8,
        "pool-history" => 4,
        "wallet-backfill" | "candle-repair" => 2,
        _ => 1,
    }
}

fn defaults() -> Value {
    json!({
        "worker.anti_entropy":{"warm_ms":300000,"cooling_ms":3600000,"batch":500},
        "worker.provider_refresh":{"tick_ms":60000,"batch":20,"concurrency":4,"max_age_s":604800,"retry":{"base_ms":60000,"cap_ms":3600000},"max_attempts":5},
        "worker.provider_budget":{"goplus":{"month_cap":900000,"reserve":0,"stop_share":0.9},"honeypot":{"month_cap":900000,"reserve":0,"stop_share":0.9},"geckoterminal":{"month_cap":900000,"reserve":0,"stop_share":0.9},"codex":{"month_cap":0,"reserve":0,"stop_share":0.9}},
        "worker.refresh":{"tick_ms":1000,"batch":500,"lookahead_ms":1000,"retry":{"base_ms":1000,"cap_ms":60000},"max_attempts":5,"done_batch":100,"multicall":{"gasPerMember":500000,"maxReturnBytes":4096,"maxMembers":200}},
        "worker.sanctions":{"tick_s":86400},
        "worker.fx":{"tick_ms":3600000,"currencies":["EUR","IDR"]},
        "worker.wallet_backfill":{"blocks_per_read":2000,"tokens_per_query":32,"header_concurrency":8},
        "worker.position_history":{"tick_ms":5000,"depth":12,"probes":4000,"lease_s":600,"retry_s":30},
        "worker.pool_history":{"replay_days":7,"provider_days":30,"provider_chunk_days":80,"blocks_per_read":2000,"header_concurrency":8},
        "worker.pool_fee":{"tick_ms":10000,"batch":100,"max_age_s":3600},
        "worker.token_metadata":{"tick_ms":5000,"batch":60,"max_attempts":3},
        "worker.supply":{"tick_ms":5000,"batch":100,"interval_s":21600,"max_age_s":43200,"retry_s":300},
        "worker.token_prices":{"tick_ms":500,"oracle_ms":60000,"retention_s":259200,"batch":128,"min_weight_usd":1000,"outlier_bps":1000,"peg_bps":100,"max_routes":64,"max_age_s":300,"max_pools":50000},
        "worker.warm_up":{"tick_ms":10000,"batch":500,"concurrency":8,"max_pools":50000},
        "worker.discover":{"tick_ms":15000,"batch":500,"k":100},
        "worker.attention_trim":{"tick_ms":60000,"batch":500},
        "worker.outbox":{"poll_ms":500,"batch":500,"rebuild_window_s":86400},
        "worker.lease":{"ttl_ms":15000,"renew_ms":5000,"drain_ms":10000},
        "worker.position_valuation":{"tick_s":60,"batch":500},
        "worker.alert_range":{"tick_s":60,"batch":500,"stale_s":300},
        "worker.alert_account":{"tick_s":60,"batch":500,"lookback_s":600},
        "worker.alert_digest":{"tick_s":3600,"batch":500,"max_lines":20},
        "worker.idempotency_purge":{"tick_s":86400,"batch":10000},
        "worker.candle_repair":{"swap_days":30,"lower_days":7,"indexer_lag_blocks":200,"settle_s":3600,"recheck_s":300,"max_wait_s":86400}
    })
}

pub(in crate::intake) fn number(value: &Value, key: &str) -> Result<i32, Error> {
    value[key]
        .as_i64()
        .and_then(|n| i32::try_from(n).ok())
        .ok_or(Error::InvalidConfig)
}

fn valid(key: &str, default: &Value, row: &Value) -> bool {
    if key == "worker.provider_budget" {
        return row.as_object().is_some_and(|all| {
            all.len() == 4
                && ["goplus", "honeypot", "geckoterminal", "codex"]
                    .iter()
                    .all(|name| {
                        let limits = &row[name];
                        limits.as_object().is_some_and(|o| o.len() == 3)
                            && ["month_cap", "reserve"]
                                .iter()
                                .all(|k| limits[k].as_u64().is_some_and(|v| v <= 1_000_000_000))
                            && limits["stop_share"]
                                .as_f64()
                                .is_some_and(|share| (0.0..=1.0).contains(&share))
                    })
        });
    }
    if key == "worker.refresh" {
        #[cfg(feature = "dispatch-executable")]
        return refresh::Settings::parse(row).is_some();
        #[cfg(not(feature = "dispatch-executable"))]
        return row == default;
    }
    let (Some(default), Some(row)) = (default.as_object(), row.as_object()) else {
        return false;
    };
    if default.len() != row.len() {
        return false;
    }
    if key == "worker.supply"
        && row.get("max_age_s").and_then(Value::as_i64)
            < row.get("interval_s").and_then(Value::as_i64)
    {
        return false;
    }
    if key == "worker.lease"
        && !(row.get("renew_ms").and_then(Value::as_i64)
            < row.get("drain_ms").and_then(Value::as_i64)
            && row.get("drain_ms").and_then(Value::as_i64)
                < row.get("ttl_ms").and_then(Value::as_i64))
    {
        return false;
    }
    default.keys().all(|field| {
        if key == "worker.fx" && field == "currencies" {
            return row
                .get(field)
                .and_then(Value::as_array)
                .is_some_and(|codes| {
                    (1..=32).contains(&codes.len())
                        && codes.iter().all(|v| {
                            v.as_str().is_some_and(|code| {
                                code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase())
                            })
                        })
                });
        }
        if key == "worker.provider_refresh" && field == "retry" {
            return row.get(field).and_then(|r| {
                let base = number(r, "base_ms").ok()?;
                let cap = number(r, "cap_ms").ok()?;
                Some(r.as_object()?.len() == 2 && (1..=cap).contains(&base) && cap <= 3_600_000)
            }) == Some(true);
        }
        let (lo, hi) = match field.as_str() {
            "max_attempts" if key == "worker.provider_refresh" => (1, 20),
            "batch" if key == "worker.provider_refresh" => (1, 500),
            "concurrency" if key == "worker.provider_refresh" => (1, 16),
            "batch" if key == "worker.idempotency_purge" => (1, 100000),
            "k" => (1, 500),
            "retention_s" => (172800, 31536000),
            "max_pools" => (1, 1000000),
            "outlier_bps" | "peg_bps" => (1, 10000),
            "max_routes" => (1, 512),
            "concurrency" => (1, 64),
            "batch" if key == "worker.supply" => (1, 100),
            "interval_s" | "retry_s" if key == "worker.supply" => (60, 604800),
            "batch" if key == "worker.pool_fee" => (1, 500),
            "max_attempts" => (1, 100),
            "batch"
                if matches!(
                    key,
                    "worker.anti_entropy"
                        | "worker.token_metadata"
                        | "worker.attention_trim"
                        | "worker.discover"
                ) =>
            {
                (1, 1000)
            }
            "batch" => (1, 5000),
            "max_lines" => (1, 100),
            "replay_days" => (1, 7),
            "provider_days" => (1, 365),
            "provider_chunk_days" => (1, 83),
            "blocks_per_read" => (1, 100000),
            "header_concurrency" | "tokens_per_query" => (1, 32),
            // One change takes up to 30 probes, and four changes are searched at a time.
            "probes" => (200, 100000),
            "depth" => (0, 10000),
            "swap_days" => (2, 30),
            "lower_days" => (1, 7),
            "indexer_lag_blocks" => (0, 1000000),
            "settle_s" => (0, 86400),
            "recheck_s" => (1, 3600),
            "max_wait_s" => (0, 604800),
            s if s.ends_with("_ms") => (1, 3600000),
            _ => (1, 31536000),
        };
        row.get(field)
            .and_then(Value::as_i64)
            .is_some_and(|n| (lo..=hi).contains(&n))
    })
}

#[cfg(feature = "dispatch-executable")]
pub(crate) fn drain_ms(raw: Option<&str>) -> Result<i32, Error> {
    let value: Value =
        serde_json::from_str(raw.unwrap_or("null")).map_err(|_| Error::InvalidConfig)?;
    let default = &defaults()["worker.lease"];
    number(
        if valid("worker.lease", default, &value) {
            &value
        } else {
            default
        },
        "drain_ms",
    )
}

pub(crate) async fn read_settings(queue: &Intake) -> Result<Value, Error> {
    let mut settings = defaults();
    let rows:Vec<(String,String)>=sqlx::query_as("SELECT key,value::text FROM system.settings WHERE key IN (
         'worker.outbox','worker.lease','worker.position_valuation','worker.alert_range','worker.alert_account',
         'worker.alert_digest','worker.idempotency_purge','worker.candle_repair','worker.anti_entropy','worker.refresh','worker.provider_refresh','worker.provider_budget','worker.sanctions','worker.fx','worker.pool_fee','worker.pool_history','worker.wallet_backfill','worker.position_history','worker.token_metadata','worker.token_prices','worker.supply','worker.warm_up','worker.attention_trim','worker.discover')").fetch_all(&queue.pool).await?;
    for (k, raw) in rows {
        let mut value: Value = serde_json::from_str(&raw).map_err(|_| Error::InvalidConfig)?;
        if k == "worker.provider_budget"
            && let Some(entries) = value.as_object_mut()
        {
            entries
                .entry("codex")
                .or_insert_with(|| settings[&k]["codex"].clone());
        }
        if k == "worker.pool_history"
            && let Some(entries) = value.as_object_mut()
        {
            entries
                .entry("provider_chunk_days")
                .or_insert_with(|| settings[&k]["provider_chunk_days"].clone());
        }
        if valid(&k, &settings[&k], &value) {
            settings[k] = value;
        }
    }

    Ok(settings)
}

#[derive(Clone, Copy)]
pub enum CacheRole {
    WarmUp,
    Discover,
    AttentionTrim,
}

impl CacheRole {
    /// Schedule per enabled chain, including chains without an RPC endpoint. A cache
    /// transport must be supplied explicitly. A pass admits at most one job.
    pub async fn pass(
        self,
        queue: &Intake,
        env: &str,
        now_ms: i64,
        stop: &DrainCancellation,
        cache: &mut impl Cache,
    ) -> Result<(), Error> {
        if stop.stop_requested() {
            return Ok(());
        }
        if !matches!(env, "local" | "staging" | "production") {
            return Err(Error::InvalidConfig);
        }
        let settings = read_settings(queue).await?;
        let kind = match self {
            Self::WarmUp => "warm-up",
            Self::Discover => "discover",
            Self::AttentionTrim => "attention-trim",
        };
        let cfg = &settings[format!("worker.{}", kind.replace('-', "_"))];
        let every = i64::from(number(cfg, "tick_ms")?);
        let scopes: Vec<String> = match self {
            Self::WarmUp => vec![String::new()],
            _ => {
                sqlx::query_scalar(
                    "SELECT caip2 FROM network.chains WHERE enabled ORDER BY chain_no",
                )
                .fetch_all(&queue.pool)
                .await?
            }
        };
        let mut created = false;
        for scope in scopes {
            if stop.stop_requested() {
                return Ok(());
            }
            created |= queue
                .enqueue(&Request::tick(kind, &scope, now_ms, every)?)
                .await?;
        }
        if created {
            sqlx::query("SELECT worker_job.sweep($1,1000)")
                .bind(kind)
                .execute(&queue.pool)
                .await?;
        }
        let Some(job) = queue
            .claim(kind, number(&settings["worker.lease"], "ttl_ms")?, stop)
            .await?
        else {
            return Ok(());
        };
        let batch = number(cfg, "batch")?;
        let pass = attention::Pass {
            env,
            now_ms,
            batch: batch as usize,
            stop,
        };
        let result = match self {
            Self::WarmUp => queue
                .warm_up(
                    &job,
                    env,
                    warm::Settings {
                        batch,
                        concurrency: number(cfg, "concurrency")? as usize,
                        max_pools: number(cfg, "max_pools")?,
                    },
                    stop,
                    cache,
                )
                .await
                .map(|_| ()),
            Self::Discover => queue
                .discover(&job, &pass, number(cfg, "k")? as usize, every, cache)
                .await
                .map(|_| ()),
            Self::AttentionTrim => queue.attention_trim(&job, &pass, cache).await.map(|_| ()),
        };
        settle(queue, &job, result).await
    }
}

/// Claim only work for the chain the caller can read. Other replicas may have different endpoints.
async fn chain_job(
    queue: &Intake,
    kind: &'static str,
    chain: &str,
    now_ms: i64,
    stop: &DrainCancellation,
) -> Result<Option<(queue::Job, Value, Value)>, Error> {
    if stop.stop_requested() {
        return Ok(None);
    }
    if !matches!(crate::outbox::caip2(chain), Some(("eip155", id)) if id.parse::<u64>().is_ok_and(|n| n>0 && n.to_string()==id))
    {
        return Err(Error::InvalidConfig);
    }
    let mut settings = read_settings(queue).await?;
    let cfg = settings[format!("worker.{}", kind.replace('-', "_"))].take();
    let cadence = i64::from(number(&cfg, "tick_ms")?);
    if queue
        .enqueue(&Request::tick(kind, chain, now_ms, cadence)?)
        .await?
    {
        sqlx::query("SELECT worker_job.sweep($1,1000)")
            .bind(kind)
            .execute(&queue.pool)
            .await?;
    }
    let ttl = number(&settings["worker.lease"], "ttl_ms")?;
    Ok(queue
        .claim_scope(kind, Some(chain), ttl, stop)
        .await?
        .map(|job| (job, cfg, settings)))
}

#[derive(Default)]
pub struct TokenMetadata {
    cursors: std::collections::HashMap<String, token_facts::TokenCursor>,
}

impl TokenMetadata {
    /// Each result group answers name, symbol and decimals for the corresponding token.
    pub async fn pass(
        &mut self,
        queue: &Intake,
        chain: &str,
        now_ms: i64,
        stop: &DrainCancellation,
        read: impl AsyncFnOnce(Vec<[u8; 20]>) -> Option<Vec<[Option<Vec<u8>>; 3]>>,
    ) -> Result<(), Error> {
        let Some((job, cfg, lease)) =
            chain_job(queue, "token-metadata", chain, now_ms, stop).await?
        else {
            return Ok(());
        };
        let cursor = self.cursors.entry(chain.to_owned()).or_default();
        let result = cursor
            .run(
                queue,
                &job,
                number(&cfg, "batch")?,
                number(&cfg, "max_attempts")? as u8,
                async |addresses| {
                    let count = addresses.len();
                    let groups = read_with_lease(queue, &job, &lease, read(addresses))
                        .await?
                        .filter(|g| g.len() == count)
                        .ok_or(Error::NotReady)?;
                    Ok(groups
                        .into_iter()
                        .map(|group| {
                            token_facts::Answer::decode(group.each_ref().map(Option::as_deref))
                        })
                        .collect())
                },
            )
            .await
            .map(|_| ());
        settle_read(queue, &job, result).await
    }
}

#[derive(Default)]
pub struct PoolFees {
    cursors: std::collections::HashMap<String, i64>,
}

impl PoolFees {
    pub async fn pass(
        &mut self,
        queue: &Intake,
        chain: &str,
        now_ms: i64,
        stop: &DrainCancellation,
        read: impl AsyncFnOnce(Vec<fees::Call>) -> Option<Vec<Option<[u8; 32]>>>,
    ) -> Result<(), Error> {
        let Some((job, cfg, lease)) = chain_job(queue, "pool-fee", chain, now_ms, stop).await?
        else {
            return Ok(());
        };
        let cursor = self.cursors.entry(chain.to_owned()).or_default();
        let result = queue
            .pool_fees(
                &job,
                *cursor,
                number(&cfg, "batch")?,
                now_ms,
                number(&cfg, "max_age_s")?,
                async |calls| {
                    let count = calls.len();
                    read_with_lease(queue, &job, &lease, read(calls))
                        .await?
                        .filter(|answers| answers.len() == count)
                        .ok_or(Error::NotReady)
                },
            )
            .await
            .map(|page| *cursor = page.cursor);
        settle_read(queue, &job, result).await
    }
}

#[cfg(feature = "dispatch-executable")]
pub async fn refresh_pass(
    queue: &Intake,
    env: &str,
    chain: &str,
    now_ms: i64,
    stop: &DrainCancellation,
    cache: &mut impl Cache,
    read: impl AsyncFnOnce(Vec<refresh::Member>, refresh::Limits) -> Option<refresh::Page>,
) -> Result<(), Error> {
    if !matches!(env, "local" | "staging" | "production") {
        return Err(Error::InvalidConfig);
    }
    let Some((job, cfg, lease)) = chain_job(queue, "refresh", chain, now_ms, stop).await? else {
        return Ok(());
    };
    let settings = refresh::Settings::parse(&cfg).ok_or(Error::InvalidConfig)?;
    let pass = attention::Pass {
        env,
        now_ms,
        stop,
        batch: number(&cfg, "batch")? as usize,
    };
    let result = refresh::run(
        queue,
        &job,
        &pass,
        settings,
        cache,
        async |members, limits| read_with_lease(queue, &job, &lease, read(members, limits)).await,
    )
    .await;
    settle_read(queue, &job, result).await
}

/// The renewal future only runs while waiting on HTTP. It never races the fenced write.
pub(in crate::intake) async fn read_with_lease<T>(
    queue: &Intake,
    job: &queue::Job,
    settings: &Value,
    read: impl Future<Output = T>,
) -> Result<T, Error> {
    #[cfg(feature = "dispatch-executable")]
    {
        let interval = Duration::from_millis(number(&settings["worker.lease"], "renew_ms")? as u64);
        tokio::pin!(read);
        loop {
            tokio::select! {
                result=&mut read=>return Ok(result),
                _=tokio::time::sleep(interval)=>queue.renew(job).await?,
            }
        }
    }
    #[cfg(not(feature = "dispatch-executable"))]
    {
        let _ = (queue, job, settings);
        Ok(read.await)
    }
}

/// The guarded reader must enforce application/json, 2xx and the 1 MiB cap.
pub async fn fx_pass(
    queue: &Intake,
    now_ms: i64,
    stop: &DrainCancellation,
    observed_seconds: impl Fn() -> i64,
    mut guarded_json: impl AsyncFnMut(String) -> Option<String>,
) -> Result<(), Error> {
    if stop.stop_requested() {
        return Ok(());
    }
    let settings = read_settings(queue).await?;
    let cfg = &settings["worker.fx"];
    let currencies: Vec<String> =
        serde_json::from_value(cfg["currencies"].clone()).map_err(|_| Error::InvalidConfig)?;
    let every = i64::from(number(cfg, "tick_ms")?);
    let Some(job) = provider_job(queue, "fx", now_ms, every, &settings, stop).await? else {
        return Ok(());
    };
    let result = queue
        .refresh_fx(
            &job,
            &settings,
            &currencies,
            observed_seconds,
            async |feed| guarded_json(feed.url(&currencies)).await,
        )
        .await
        .map(|_| ());
    // refresh_fx has already recorded the provider failure and scheduled its retry.
    if matches!(result, Err(Error::NotReady)) {
        return result;
    }
    settle(queue, &job, result).await
}

/// Fetch both Treasury exports for the same publication. A missing timestamp is a failed read.
pub async fn sanctions_pass(
    queue: &Intake,
    now_ms: i64,
    stop: &DrainCancellation,
    guarded_csv: impl AsyncFnMut(&'static str) -> Option<sanctions::File>,
) -> Result<(), Error> {
    if stop.stop_requested() {
        return Ok(());
    }
    let settings = read_settings(queue).await?;
    let every = i64::from(number(&settings["worker.sanctions"], "tick_s")?) * 1000;
    let Some(job) = provider_job(queue, "sanctions", now_ms, every, &settings, stop).await? else {
        return Ok(());
    };
    let result = queue
        .sanctions(&job, &settings, now_ms, guarded_csv)
        .await
        .map(|_| ());
    if matches!(result, Err(Error::NotReady)) {
        return result;
    }
    settle(queue, &job, result).await
}

async fn provider_job(
    queue: &Intake,
    kind: &'static str,
    now_ms: i64,
    every: i64,
    settings: &Value,
    stop: &DrainCancellation,
) -> Result<Option<queue::Job>, Error> {
    if queue
        .enqueue(&Request::tick(kind, "", now_ms, every)?)
        .await?
    {
        sqlx::query("SELECT worker_job.sweep($1,1000)")
            .bind(kind)
            .execute(&queue.pool)
            .await?;
    }
    queue
        .claim(kind, number(&settings["worker.lease"], "ttl_ms")?, stop)
        .await
}

pub(in crate::intake) async fn settle_read(
    queue: &Intake,
    job: &queue::Job,
    result: Result<(), Error>,
) -> Result<(), Error> {
    if matches!(result, Err(Error::NotReady)) {
        queue.fail(job, Failure::Provider).await?;
        return Err(Error::NotReady);
    }
    settle(queue, job, result).await
}

async fn settle(queue: &Intake, job: &queue::Job, result: Result<(), Error>) -> Result<(), Error> {
    if let Err(error) = result {
        match error {
            Error::NotOwner | Error::ReceiptNotRecorded => return Err(error),
            Error::InvalidConfig => queue.fail(job, Failure::InvalidPayload).await?,
            _ => queue.fail(job, Failure::Storage).await?,
        }
        return Err(error);
    }
    Ok(())
}

/// A job's failure is its own: its row holds the error and the retry, or its lease lapses and it is claimed again.
/// Only losing the queue stops the other roles of this process.
fn contain(kind: &str, result: Result<(), Error>) -> Result<(), Error> {
    match result {
        Err(Error::NotOwner) => return Err(Error::NotOwner),
        // The provider or a prerequisite is not there yet, and the retry is scheduled.
        Ok(()) | Err(Error::NotReady) => {}
        Err(error) => eprintln!("invictus-worker: {kind}: {error}"),
    }
    Ok(())
}

/// Outbox scheduling uses the source row locks as the work reservation. Each transaction
/// publishes its receipt before acknowledging the source, including during shutdown.
pub async fn dispatch_pass(queue: &Intake, stop: &DrainCancellation) -> Result<Duration, Error> {
    let raw: Option<String> = sqlx::query_scalar(
        "SELECT value::text FROM worker_job.dispatch_settings WHERE key='worker.outbox'",
    )
    .fetch_optional(&queue.pool)
    .await?;
    let value: Value =
        serde_json::from_str(raw.as_deref().unwrap_or("null")).map_err(|_| Error::InvalidConfig)?;
    let default = &defaults()["worker.outbox"];
    let cfg = if valid("worker.outbox", default, &value) {
        &value
    } else {
        default
    };
    let budget = NonZeroU8::new(number(cfg, "batch")?.min(i32::from(MAX_DRAIN)) as u8)
        .ok_or(Error::InvalidConfig)?;
    while !stop.stop_requested() && queue.drain_until(budget, stop).await?.stop == DrainStop::Budget
    {
    }
    Ok(Duration::from_millis(number(cfg, "poll_ms")? as u64))
}

impl Service {
    pub fn new(list: &str) -> Result<Self, Error> {
        let mut roles = Vec::new();
        for name in list.split(',') {
            let kind = ROLES
                .iter()
                .copied()
                .find(|&k| k == name.trim())
                .ok_or(Error::InvalidConfig)?;
            if roles.contains(&kind) {
                return Err(Error::InvalidConfig);
            }
            roles.push(kind);
        }
        #[cfg(feature = "dispatch-executable")]
        let endpoints = if roles.iter().any(|k| {
            matches!(
                *k,
                "token-metadata" | "pool-fee" | "pool-history" | "wallet-backfill"
            )
        }) {
            let endpoints = multicall::Endpoint::configured()?;
            if endpoints.is_empty() {
                return Err(Error::InvalidConfig);
            }
            endpoints
        } else if roles.contains(&"token-prices") {
            multicall::Endpoint::configured()?
        } else {
            Vec::new()
        };
        // Supply reads share the price role and drain but never delay its notification loop.
        #[cfg(feature = "dispatch-executable")]
        if roles.contains(&"token-prices") {
            roles.push("token-supply");
        }
        // The guarded client rejects requests at capacity. Allow each active slot its full fan-out.
        #[cfg(feature = "dispatch-executable")]
        let capacity = roles
            .iter()
            .map(|kind| {
                let calls = match *kind {
                    "enrich" => 3,
                    "pool-history" | "wallet-backfill" => multicall::BACKFILL_CONCURRENCY,
                    _ => 1,
                };
                concurrency(kind) * calls
            })
            .sum();
        let workers = roles
            .into_iter()
            .flat_map(|kind| {
                (0..concurrency(kind)).map(move |_| Worker {
                    kind,
                    #[cfg(feature = "dispatch-executable")]
                    tokens: TokenMetadata::default(),
                    #[cfg(feature = "dispatch-executable")]
                    fees: PoolFees::default(),
                    #[cfg(feature = "dispatch-executable")]
                    priced: 0,
                    #[cfg(feature = "dispatch-executable")]
                    settled: 0,
                })
            })
            .collect();
        Ok(Self {
            workers,
            resources: Resources {
                #[cfg(feature = "dispatch-executable")]
                endpoints,
                #[cfg(feature = "dispatch-executable")]
                http: invictus_providers::http::Client::new(capacity),
            },
        })
    }

    /// A bounded round for callers supplying a fixed clock.
    pub async fn pass(
        &mut self,
        queue: &Intake,
        now_ms: i64,
        stop: &DrainCancellation,
    ) -> Result<Duration, Error> {
        self.drive(queue, Some(now_ms), stop, Duration::ZERO).await
    }

    #[cfg(feature = "dispatch-executable")]
    pub async fn run(
        &mut self,
        queue: &Intake,
        stop: &DrainCancellation,
        drain: Duration,
    ) -> Result<(), Error> {
        self.drive(queue, None, stop, drain).await.map(|_| ())
    }

    async fn drive(
        &mut self,
        queue: &Intake,
        once: Option<i64>,
        stop: &DrainCancellation,
        _drain: Duration,
    ) -> Result<Duration, Error> {
        let mut queues = Vec::with_capacity(self.workers.len());
        for _ in &self.workers {
            let mut local = Intake::new(
                queue.pool.clone(),
                &queue.database,
                &queue.role,
                &queue.legacy_role,
            )?;
            local.claims = Some(Default::default());
            queues.push(local);
        }
        let work = async {
            let workers = self
                .workers
                .iter_mut()
                .zip(&queues)
                .map(|(w, q)| Box::pin(w.work(&self.resources, q, once, stop)))
                .collect::<Vec<_>>();
            join(workers)
                .await?
                .into_iter()
                .min()
                .ok_or(Error::InvalidConfig)
        };
        #[cfg(not(feature = "dispatch-executable"))]
        return work.await;
        #[cfg(feature = "dispatch-executable")]
        {
            {
                tokio::pin!(work);
                tokio::select! {
                    biased;
                    _=stop.cancelled()=> {
                        // Reserve the rest of the drain budget for rolling back and returning leases.
                        if let Ok(result)=tokio::time::timeout(_drain / 2, &mut work).await { result?; }
                    }
                    result=&mut work=>return result,
                }
            }
            let mut leases = Vec::new();
            for q in queues {
                if let Some(claims) = q.claims {
                    leases.extend(claims.into_inner().map_err(|_| Error::Storage)?.leases);
                }
            }
            if !leases.is_empty() {
                let mut tx = queue.pool.begin().await?;
                set_transaction_limits(&mut tx).await?;
                queue.require_owner(&mut tx, true).await?;
                sqlx::query("UPDATE worker_job.jobs j SET state='queued',lease_owner=NULL,
                    lease_until=NULL,attempts=attempts-1
                    FROM jsonb_to_recordset($1::text::jsonb) AS c(kind text,key text,owner uuid,fence bigint)
                    WHERE (j.kind,j.key,j.lease_owner,j.fence)=(c.kind,c.key,c.owner,c.fence)
                      AND j.state='leased' AND j.lease_until>clock_timestamp()")
                    .bind(Value::Array(leases).to_string()).execute(&mut *tx).await?;
                tx.commit().await?;
            }
            Ok(Duration::ZERO)
        }
    }
}

// A small, fixed set of borrowed futures. No background task can outlive the drain.
pub(in crate::intake) async fn join<T, F: Future<Output = Result<T, Error>>>(
    mut workers: Vec<std::pin::Pin<Box<F>>>,
) -> Result<Vec<T>, Error> {
    use std::task::Poll;
    let mut completed = Vec::with_capacity(workers.len());
    std::future::poll_fn(move |cx| {
        let mut i = 0;
        while i < workers.len() {
            match workers[i].as_mut().poll(cx) {
                Poll::Pending => i += 1,
                Poll::Ready(result) => {
                    completed.push(result?);
                    drop(workers.swap_remove(i));
                }
            }
        }
        if workers.is_empty() {
            Poll::Ready(Ok(std::mem::take(&mut completed)))
        } else {
            Poll::Pending
        }
    })
    .await
}

impl Worker {
    async fn work(
        &mut self,
        resources: &Resources,
        queue: &Intake,
        once: Option<i64>,
        stop: &DrainCancellation,
    ) -> Result<Duration, Error> {
        #[cfg(feature = "dispatch-executable")]
        let mut listener = if self.kind == "token-prices" && once.is_none() {
            let mut listener = sqlx::postgres::PgListener::connect_with(&queue.pool).await?;
            listener.listen("market_due").await?;
            Some(listener)
        } else {
            None
        };
        while !stop.stop_requested() {
            let now_ms = match once {
                Some(now) => now,
                None => {
                    sqlx::query_scalar(
                        "SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint",
                    )
                    .fetch_one(&queue.pool)
                    .await?
                }
            };
            let settings = read_settings(queue).await?;
            if stop.stop_requested() {
                break;
            }
            self.one(resources, queue, now_ms, stop, &settings).await?;
            if stop.stop_requested() {
                break;
            }
            let busy = {
                let mut claims = queue
                    .claims
                    .as_ref()
                    .ok_or(Error::InvalidConfig)?
                    .lock()
                    .map_err(|_| Error::Storage)?;
                claims.leases.clear();
                std::mem::take(&mut claims.advanced)
            };
            let wait = if busy {
                Duration::ZERO
            } else if self.kind == "token-supply" {
                Duration::from_millis(number(&settings["worker.supply"], "tick_ms")? as u64)
            } else if self.kind == "token-prices" {
                Duration::from_millis(number(&settings["worker.token_prices"], "tick_ms")? as u64)
            } else {
                Duration::from_millis(number(&settings["worker.outbox"], "poll_ms")? as u64)
            };
            if once.is_some() {
                return Ok(wait);
            }
            #[cfg(feature = "dispatch-executable")]
            if !busy {
                if let Some(listener) = listener.as_mut() {
                    tokio::select! {
                        _=tokio::time::sleep(wait)=>{},
                        _=stop.cancelled()=>break,
                        result=listener.try_recv()=>{result?;}
                    }
                    continue;
                }
                tokio::select! {_=tokio::time::sleep(wait)=>{},_=stop.cancelled()=>break}
            }
        }
        Ok(Duration::ZERO)
    }

    async fn one(
        &mut self,
        resources: &Resources,
        queue: &Intake,
        now_ms: i64,
        stop: &DrainCancellation,
        settings: &Value,
    ) -> Result<(), Error> {
        #[cfg(not(feature = "dispatch-executable"))]
        let _ = resources;
        let kind = self.kind;
        let ttl = number(&settings["worker.lease"], "ttl_ms")?;
        #[cfg(feature = "dispatch-executable")]
        if matches!(kind, "pool-history" | "wallet-backfill") {
            if let Some(job) = queue.claim(kind, ttl, stop).await? {
                let result = if kind == "wallet-backfill" {
                    queue.wallet_added(&job).await
                } else {
                    logs::replay(
                        queue,
                        &job,
                        &resources.http,
                        &resources.endpoints,
                        (settings, now_ms),
                        stop,
                    )
                    .await
                };
                if !stop.stop_requested() {
                    contain(kind, settle_read(queue, &job, result).await)?;
                }
            }
            let tick = i64::from(number(&settings["worker.position_history"], "tick_ms")?);
            if kind == "wallet-backfill"
                && !stop.stop_requested()
                && now_ms.saturating_sub(self.settled) >= tick
            {
                let result =
                    manager::pass(queue, &resources.http, &resources.endpoints, settings, stop)
                        .await;
                if matches!(result, Ok(false)) {
                    self.settled = now_ms;
                }
                contain(kind, result.map(|_| ()))?;
            }
            return Ok(());
        }
        #[cfg(feature = "dispatch-executable")]
        if matches!(kind, "token-metadata" | "pool-fee") {
            let limits = refresh::Settings::parse(&settings["worker.refresh"])
                .ok_or(Error::InvalidConfig)?
                .multicall;
            for endpoint in &resources.endpoints {
                if stop.stop_requested() {
                    break;
                }
                let result = if kind == "token-metadata" {
                    self.tokens
                        .pass(queue, endpoint.chain, now_ms, stop, async |addresses| {
                            endpoint.tokens(&resources.http, addresses, limits).await
                        })
                        .await
                } else {
                    self.fees
                        .pass(queue, endpoint.chain, now_ms, stop, async |calls| {
                            endpoint.fees(&resources.http, calls, limits).await
                        })
                        .await
                };
                contain(kind, result)?;
            }
            return Ok(());
        }
        #[cfg(feature = "dispatch-executable")]
        if kind == "token-supply" {
            return contain(
                kind,
                market::supply::read(queue, &resources.http, &resources.endpoints, settings, stop)
                    .await,
            );
        }
        #[cfg(feature = "dispatch-executable")]
        if kind == "token-prices" {
            let cfg = &settings["worker.token_prices"];
            if self.priced == 0
                || now_ms.saturating_sub(self.priced) >= i64::from(number(cfg, "oracle_ms")?)
            {
                self.priced = now_ms;
                contain(
                    kind,
                    market::oracle::read(
                        queue,
                        &resources.http,
                        &resources.endpoints,
                        settings,
                        now_ms / 1000,
                    )
                    .await,
                )?;
            }
            let chains: Vec<i16> = sqlx::query_scalar(
                "SELECT chain_no FROM network.chains WHERE enabled ORDER BY chain_no",
            )
            .fetch_all(&queue.pool)
            .await?;
            for chain in chains {
                if stop.stop_requested() {
                    break;
                }
                contain(
                    kind,
                    queue.price_tokens(chain, now_ms, cfg).await.map(|_| ()),
                )?;
                contain(kind, queue.cards(chain, number(cfg, "batch")?).await)?;
            }
            return Ok(());
        }
        #[cfg(feature = "dispatch-executable")]
        if matches!(kind, "enrich" | "fx" | "sanctions") {
            tokio::select! {
                biased;
                _ = stop.cancelled() => (),
                result = providers::pass(&resources.http,queue,kind,now_ms,stop) => contain(kind,result)?,
            }
            return Ok(());
        }
        let cfg = &settings[format!("worker.{}", kind.replace('-', "_"))];
        if kind != "candle-repair" {
            let cadence = i64::from(number(cfg, "tick_s")?) * 1000;
            if queue
                .enqueue(&Request::tick(kind, "", now_ms, cadence)?)
                .await?
            {
                sqlx::query("SELECT worker_job.sweep($1,1000)")
                    .bind(kind)
                    .execute(&queue.pool)
                    .await?;
            }
        }
        let Some(job) = queue.claim(kind, ttl, stop).await? else {
            return Ok(());
        };
        let result = execute(queue, &job, now_ms, cfg).await;
        contain(kind, settle(queue, &job, result).await)?;
        Ok(())
    }
}

async fn execute(queue: &Intake, job: &queue::Job, now_ms: i64, cfg: &Value) -> Result<(), Error> {
    let get = |k| number(cfg, k);
    if job.kind() == "candle-repair" {
        queue
            .repair(
                job,
                now_ms / 1000,
                &repair::Settings {
                    swap_days: get("swap_days")?.into(),
                    lower_days: get("lower_days")?.into(),
                    indexer_lag_blocks: get("indexer_lag_blocks")?.into(),
                    settle_s: get("settle_s")?.into(),
                    recheck_s: std::num::NonZeroU16::new(get("recheck_s")? as u16)
                        .ok_or(Error::InvalidConfig)?,
                    max_wait_s: get("max_wait_s")?.into(),
                },
            )
            .await?;
        return Ok(());
    }
    let batch = get("batch")?;
    match job.kind() {
        "position-valuation" => {
            queue.value_positions(job, now_ms, batch).await?;
        }
        "idempotency-purge" => {
            queue.purge(job, now_ms, batch).await?;
        }
        kind => {
            let mode = match kind {
                "alert-range" => Alerts::Range {
                    stale_s: get("stale_s")?,
                },
                "alert-account" => Alerts::Account {
                    lookback_s: get("lookback_s")?,
                },
                "alert-digest" => Alerts::Digest {
                    max_lines: get("max_lines")?,
                },
                _ => return Err(Error::InvalidConfig),
            };
            queue.alerts(job, now_ms, batch, mode).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_follow_typescript_and_roles_fail_closed() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/settings.json")).unwrap();
        // Prices have no TypeScript counterpart: nothing there writes them.
        let mut shared = defaults();
        let own = shared
            .as_object_mut()
            .unwrap()
            .remove("worker.token_prices")
            .unwrap();
        assert!(valid("worker.token_prices", &own, &own));
        assert_eq!(own["oracle_ms"], 60000);
        assert_eq!(own["batch"], 128);
        assert_eq!(own["tick_ms"], 500);
        assert_eq!(own["retention_s"], 259200);
        let supply = shared
            .as_object_mut()
            .unwrap()
            .remove("worker.supply")
            .unwrap();
        assert!(valid("worker.supply", &supply, &supply));
        assert_eq!(supply["interval_s"], 21600);
        assert_eq!(supply["max_age_s"], 43200);
        let mut oversize = supply.clone();
        oversize["batch"] = json!(101);
        assert!(!valid("worker.supply", &supply, &oversize));
        let history = shared
            .as_object_mut()
            .unwrap()
            .remove("worker.position_history")
            .unwrap();
        assert!(valid("worker.position_history", &history, &history));
        for (field, bad) in [("probes", 199), ("depth", -1), ("lease_s", 0)] {
            let mut damaged = history.clone();
            damaged[field] = json!(bad);
            assert!(!valid("worker.position_history", &history, &damaged));
        }
        let mut brief = own.clone();
        brief["retention_s"] = json!(172799);
        assert!(!valid("worker.token_prices", &own, &brief));
        assert_eq!(shared, fixture);
        let limits: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/concurrency.json")).unwrap();
        for kind in ROLES.iter().filter(|&&kind| kind != "token-prices") {
            assert_eq!(limits[*kind], concurrency(kind));
        }
        for (key, row) in fixture.as_object().unwrap() {
            assert!(valid(key, row, row));
        }
        assert!(!valid(
            "worker.fx",
            &fixture["worker.fx"],
            &json!({"tick_ms":10,"currencies":["EUR&JPY"]})
        ));
        let lease = &fixture["worker.lease"];
        assert!(!valid(
            "worker.lease",
            lease,
            &json!({"ttl_ms":2,"renew_ms":2,"drain_ms":1})
        ));
        assert!(Service::new("alert-range,alert-account").is_ok());
        for bad in [
            "",
            "unknown",
            "alert-range,refresh",
            "alert-range,alert-range",
        ] {
            assert!(Service::new(bad).is_err());
        }
    }
}
