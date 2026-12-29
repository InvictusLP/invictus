use crate::intake::*;
use queue::{Failure, Job, Request};
use std::num::NonZeroU16;

const DAY: i64 = 86400;
pub struct Settings {
    pub swap_days: i64,
    pub lower_days: i64,
    pub indexer_lag_blocks: i64,
    pub settle_s: i64,
    pub recheck_s: NonZeroU16,
    pub max_wait_s: i64,
}

#[derive(Debug, PartialEq)]
pub enum Repair {
    Deferred,
    Refused,
    Replaced {
        swaps: i64,
        removed: u64,
        written: i64,
    },
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Range {
    pool: serde_json::Value,
    from: i64,
    to: i64,
}

pub(in crate::intake) async fn remove(
    conn: &mut sqlx::PgConnection,
    id: i64,
    from: i64,
    to: i64,
) -> Result<u64, Error> {
    let mut removed = 0;
    for statement in [
        "DELETE FROM market.candles_ltf WHERE pool_id=$1 AND bucket>=to_timestamp($2::bigint) AND bucket<to_timestamp($3::bigint)",
        "DELETE FROM market.candles_htf WHERE pool_id=$1 AND bucket>=to_timestamp($2::bigint) AND bucket<to_timestamp($3::bigint)",
    ] {
        removed += sqlx::query(statement)
            .bind(id)
            .bind(from)
            .bind(to)
            .execute(&mut *conn)
            .await?
            .rows_affected();
    }

    Ok(removed)
}

pub(in crate::intake) type CandlePool = (
    i64,
    Option<i16>,
    Option<i16>,
    Option<i64>,
    Option<i64>,
    Option<i64>,
);

impl Intake {
    pub(in crate::intake) async fn candle_pool(
        &self,
        pool: &serde_json::Value,
    ) -> Result<Option<CandlePool>, Error> {
        Ok(sqlx::query_as("WITH request AS (SELECT $1::text::jsonb AS x)
           SELECT p.pool_id,t0.decimals,t1.decimals,h.latest_block-c.cursor_block,
                  extract(epoch FROM h.latest_time)::bigint,extract(epoch FROM p.created_on_chain_at)::bigint
           FROM market.pools p JOIN network.chains ch ON ch.chain_no=p.chain_no
           JOIN dex.deployments d ON d.deployment_id=p.deployment_id
           JOIN dex.variants v ON v.variant_id=p.variant_id
           JOIN dex.protocols pr ON pr.protocol_id=v.protocol_id
           JOIN asset.tokens t0 ON t0.token_id=p.token0_id
           JOIN asset.tokens t1 ON t1.token_id=p.token1_id
           LEFT JOIN network.heads h ON h.chain_no=p.chain_no
           LEFT JOIN network.checkpoints c ON c.chain_no=p.chain_no AND c.dataset='swaps' AND c.scope=''
           CROSS JOIN request
           WHERE ch.caip2=x->>'chain' AND pr.slug=x->>'protocol' AND v.slug=x->>'variant'
             AND d.slug=x->>'deployment' AND p.pool_ref=decode(substr(x#>>'{poolKey,value}',3),'hex')").bind(pool.to_string()).fetch_optional(&self.pool).await?)
    }

    pub async fn repair(&self, job: &Job, now: i64, s: &Settings) -> Result<Repair, Error> {
        if job.kind() != "candle-repair"
            || !(2..=30).contains(&s.swap_days)
            || !(1..=7).contains(&s.lower_days)
            || !(0..=1000000).contains(&s.indexer_lag_blocks)
            || !(0..=86400).contains(&s.settle_s)
            || s.recheck_s.get() > 3600
            || !(0..=604800).contains(&s.max_wait_s)
            || !(0..=253402300799).contains(&now)
        {
            return Err(Error::InvalidConfig);
        }
        let Range { pool, from, to } =
            serde_json::from_str(job.payload()).map_err(|_| Error::InvalidConfig)?;
        let request = Request::pool(pool.clone(), Some((from, to)))?;
        if !job.matches(&request) {
            return Err(Error::InvalidConfig);
        }
        let today = now / DAY * DAY;
        let ceil = today + if now == today { 0 } else { DAY };
        if from < ceil - s.swap_days * DAY
            || to > today
            || !pool["poolKey"]["value"]
                .as_str()
                .is_some_and(|key| key.starts_with("0x"))
        {
            self.fail(job, Failure::InvalidPayload).await?;
            return Ok(Repair::Refused);
        }
        let row = self.candle_pool(&pool).await?;
        let Some((id, d0, d1, lag, time, _)) = row else {
            self.fail(job, Failure::InvalidPayload).await?;
            return Ok(Repair::Refused);
        };
        let (Some(d0), Some(d1)) = (d0, d1) else {
            return Err(Error::NotReady);
        };
        let settled = to + s.settle_s;
        if lag.is_none_or(|lag| lag > s.indexer_lag_blocks) || time.is_none_or(|t| t < settled) {
            if now > settled + s.max_wait_s {
                self.fail(job, Failure::InvalidPayload).await?;
                return Ok(Repair::Refused);
            }
            self.fail(job, Failure::DeferRepair(s.recheck_s)).await?;
            return Ok(Repair::Deferred);
        }
        let lower = from.max(ceil - s.lower_days * DAY);
        let result=self.complete(job,async |conn| {
            sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))")
                .bind(format!("market.candles:{id}")).execute(&mut *conn).await?;
            let foreign:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM market.candle_coverage
               WHERE pool_id=$1 AND source<>'indexer' AND starts_at<to_timestamp($3::bigint) AND ends_at>to_timestamp($2::bigint))")
               .bind(id).bind(from).bind(to).fetch_one(&mut *conn).await?;
            if foreign {return Err(Error::InvalidConfig);}
            let (swaps,invalid):(i64,i64)=sqlx::query_as("SELECT count(*),count(*) FILTER (WHERE sqrt_price IS NULL OR sqrt_price<=0
              OR block_number NOT BETWEEN 0 AND 9007199254740991 OR event_index<0)
              FROM market.swaps WHERE pool_id=$1 AND block_time>=to_timestamp($2::bigint) AND block_time<to_timestamp($3::bigint)")
              .bind(id).bind(from).bind(to).fetch_one(&mut *conn).await?;
            if invalid!=0{return Err(Error::NotReady);}
            let removed=remove(conn,id,from,to).await?;
            let written=sqlx::query_scalar(include_str!("repair.sql")).bind(id).bind(from).bind(to)
                .bind(lower).bind(i32::from(d0)).bind(i32::from(d1)).bind(None::<String>).fetch_one(conn).await?;
            Ok(Repair::Replaced{swaps,removed,written})
        }).await;
        if matches!(result, Err(Error::InvalidConfig)) {
            self.fail(job, Failure::InvalidPayload).await?;
            return Ok(Repair::Refused);
        }
        result
    }
}
