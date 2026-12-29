//! One transaction per complete UTC day. A redelivery plans from committed coverage.
use super::*;
use crate::history::{Held, Input, Range};
use serde::Serialize;

#[derive(Serialize)]
pub struct Swap {
    pub block_number: i64,
    pub event_index: i32,
    pub at_s: i64,
    pub amount0: String,
    pub amount1: String,
    pub sqrt_price: String,
}

const DAY: i64 = 86400;

impl Swap {
    fn valid(&self, from: i64) -> bool {
        const MAX_SQRT: &str = "1461501637330902918203684832716283019655932542975";
        (0..=9_007_199_254_740_991).contains(&self.block_number)
            && self.event_index >= 0
            && (from..from + DAY).contains(&self.at_s)
            && wallet::amount(&self.amount0)
            && wallet::amount(&self.amount1)
            && wallet::amount(&self.sqrt_price)
            && self.sqrt_price != "0"
            && (self.sqrt_price.len() < MAX_SQRT.len()
                || self.sqrt_price.len() == MAX_SQRT.len() && self.sqrt_price.as_str() <= MAX_SQRT)
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    pool: serde_json::Value,
}

impl Intake {
    /// The supplied reader verifies the pool's logs against headers and emits unsigned volume legs.
    /// Failure is distinct from an empty, fully read day. No provider bars are assumed.
    pub async fn replay_history(
        &self,
        job: &queue::Job,
        now_s: u64,
        replay_days: u32,
        stop: &DrainCancellation,
        mut read: impl AsyncFnMut(&serde_json::Value, i64, i64) -> Result<Vec<Swap>, Error>,
    ) -> Result<u32, Error> {
        let Target { pool } =
            serde_json::from_str(job.payload()).map_err(|_| Error::InvalidConfig)?;
        if !job.matches(&queue::Request::pool(pool.clone(), None)?)
            || !(1..=7).contains(&replay_days)
        {
            return Err(Error::InvalidConfig);
        }
        if pool["protocol"] != "uniswap" || pool["variant"] != "v3" {
            return self.complete(job, async |_| Ok(0)).await;
        }
        let (id, d0, d1, _, _, created) =
            self.candle_pool(&pool).await?.ok_or(Error::InvalidConfig)?;
        let (Some(d0), Some(d1)) = (d0, d1) else {
            return Err(Error::NotReady);
        };
        let rows:Vec<(String,i64,i64)>=sqlx::query_as("SELECT source,extract(epoch FROM starts_at)::bigint,
            extract(epoch FROM ends_at)::bigint FROM market.candle_coverage
            WHERE pool_id=$1 AND resolution='1m' AND source IN ('indexer','history') ORDER BY starts_at")
            .bind(id).fetch_all(&self.pool).await?;
        let epoch = |n| u64::try_from(n).map_err(|_| Error::InvalidConfig);
        let mut held = Held {
            history: vec![],
            provider: vec![],
        };
        let mut own_start = None;
        for (source, a, b) in rows {
            if source == "indexer" {
                own_start = Some(epoch(a)?);
                break;
            }
            held.history.push(Range {
                from: epoch(a)?,
                to: epoch(b)?,
            });
        }
        let input = Input {
            own_start,
            created_at: created.map(epoch).transpose()?,
            now: now_s,
            replay_days,
            provider_days: 0,
            held,
        };
        let mut days = 0;
        for range in input.plan().ok_or(Error::InvalidConfig)?.replay {
            let mut from = i64::try_from(range.from).map_err(|_| Error::InvalidConfig)?;
            while (from as u64) < range.to {
                if stop.stop_requested() {
                    return Err(Error::NotReady);
                }
                let to = from.checked_add(DAY).ok_or(Error::InvalidConfig)?;
                self.renew(job).await?;
                let swaps = read(&pool, from, to).await?;
                if !swaps.iter().all(|s| s.valid(from)) {
                    return Err(Error::InvalidConfig);
                }
                let payload = serde_json::to_string(&swaps).map_err(|_| Error::InvalidConfig)?;
                self.apply_effect(job, false, async |conn| {
                    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
                        .bind(format!("market.candles:{id}"))
                        .execute(&mut *conn)
                        .await?;
                    repair::remove(conn, id, from, to).await?;
                    sqlx::query(include_str!("cut.sql"))
                        .bind(id)
                        .bind(from)
                        .bind(to)
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query(include_str!("repair.sql"))
                        .bind(id)
                        .bind(from)
                        .bind(to)
                        .bind(from)
                        .bind(i32::from(d0))
                        .bind(i32::from(d1))
                        .bind(payload)
                        .execute(&mut *conn)
                        .await?;
                    sqlx::query(include_str!("cover.sql"))
                        .bind(id)
                        .bind(from)
                        .bind(to)
                        .execute(conn)
                        .await?;
                    Ok(())
                })
                .await?;
                days += 1;
                from = to;
            }
        }
        self.complete(job, async |_| Ok(days)).await
    }
}
