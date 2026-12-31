use super::*;
use crate::candles::{Candle, INTERVALS, price_text};
use invictus_protocols::Int;
use sqlx::postgres::PgRow;

fn number(s: String) -> Result<Int> {
    s.parse()
        .map_err(|_| Error::Invalid("invalid stored integer"))
}
fn unsigned(n: i64) -> Result<u64> {
    n.try_into()
        .map_err(|_| Error::Invalid("negative time or block"))
}

// Every table identifier is a literal. Only values enter the bind list.
macro_rules! replace {
 ($table:literal,$source:expr)=>{concat!("INSERT INTO market.",$table,
 "(pool_id,resolution,bucket,basis,coverage,open,high,low,close,volume0,volume1,trades,usd_coverage) ",
 $source,
 " ON CONFLICT(pool_id,resolution,bucket) DO UPDATE SET basis=excluded.basis,coverage=excluded.coverage,
 open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume0=excluded.volume0,
 volume1=excluded.volume1,trades=excluded.trades,usd_coverage='none',volume_usd=NULL,
 token0_open_usd=NULL,token0_high_usd=NULL,token0_low_usd=NULL,token0_close_usd=NULL,
 token1_open_usd=NULL,token1_high_usd=NULL,token1_low_usd=NULL,token1_close_usd=NULL")};
}
macro_rules! join_bars{
 ($table:literal,$source:literal,$from:literal,$group:literal)=>{replace!($table,
 concat!("SELECT k.pool_id,k.resolution,to_timestamp(k.bucket),'swap','complete',
 (array_agg(c.open ORDER BY c.bucket))[1],max(c.high),min(c.low),
 (array_agg(c.close ORDER BY c.bucket DESC))[1],sum(c.volume0),sum(c.volume1),sum(c.trades),'none'
 FROM jsonb_to_recordset($1::jsonb) k(pool_id bigint,resolution text,bucket bigint,len integer)
 JOIN market.",$source," c ON c.pool_id=k.pool_id AND c.resolution='",$from,"' AND c.basis='swap'
 AND c.bucket>=to_timestamp(k.bucket) AND c.bucket<to_timestamp(k.bucket+k.len)
 WHERE k.resolution IN (",$group,") GROUP BY k.pool_id,k.resolution,k.bucket"))};
}
/// Re-read only affected minutes. Each larger bucket sees at most 60
/// finer candles, including any replacement written in this transaction.
pub(super) async fn rebuild(
    db: &mut PgConnection,
    directory: &Directory,
    rows: &[PgRow],
    rollback: bool,
) -> Result<()> {
    fold(db, directory, rows, rollback, !rollback).await
}

/// A restarted indexer can owe a fold even if the worker populated both
/// decimals before this process loaded its first directory.
pub async fn owed(db: &mut PgConnection, directory: &Directory) -> Result<Vec<i64>> {
    let ids: Vec<_> = directory
        .values()
        .filter(|p| p.scale.is_some())
        .map(|p| p.id)
        .collect();
    Ok(sqlx::query_scalar("SELECT p FROM unnest($1::bigint[]) AS p,
        LATERAL (SELECT date_trunc('minute',min(block_time)) AS minute FROM market.swaps WHERE pool_id=p) first
        WHERE first.minute IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM market.candles_ltf c WHERE c.pool_id=p AND c.resolution='1m' AND c.bucket=first.minute)")
        .bind(ids).fetch_all(db).await?)
}

/// Page by canonical event order, within one transaction per pool. Refolding
/// changes no coverage or outbox rows and re-reads entire touched minutes.
pub async fn refold(
    db: &mut PgConnection,
    cursor: Cursor,
    directory: &Directory,
    id: i64,
) -> Result<usize> {
    if !directory.values().any(|p| p.id == id && p.scale.is_some()) {
        return Err("missing decimals".into());
    }
    let mut tx = db.begin().await?;
    let fenced: Option<i64> = sqlx::query_scalar(
        "SELECT revision FROM network.checkpoints WHERE chain_no=$1
        AND dataset='swaps' AND scope='' FOR UPDATE",
    )
    .bind(cursor.chain)
    .fetch_optional(&mut *tx)
    .await?;
    if fenced != Some(cursor.revision) {
        return Err(Error::Cas);
    }
    let (mut block, mut index) = (-1i64, -1i32);
    let mut count = 0;
    loop {
        let page=sqlx::query("SELECT pool_id,block_number,event_index,floor(extract(epoch FROM block_time))::bigint AS seconds
            FROM market.swaps WHERE chain_no=$1 AND pool_id=$2 AND (block_number,event_index)>($3,$4)
            ORDER BY block_number,event_index LIMIT 5000")
            .bind(cursor.chain).bind(id).bind(block).bind(index).fetch_all(&mut *tx).await?;
        let Some(last) = page.last() else { break };
        block = last.try_get("block_number")?;
        index = last.try_get("event_index")?;
        fold(&mut tx, directory, &page, false, false).await?;
        count += page.len();
    }
    tx.commit().await?;
    Ok(count)
}
async fn fold(
    db: &mut PgConnection,
    directory: &Directory,
    rows: &[PgRow],
    rollback: bool,
    extend_coverage: bool,
) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let scales: BTreeMap<_, _> = directory.values().map(|p| (p.id, p.scale)).collect();
    let mut keys = BTreeSet::new();
    let mut last = BTreeMap::new();
    let mut touched = BTreeSet::new();
    for r in rows {
        let id: i64 = r.try_get("pool_id")?;
        let time = unsigned(r.try_get("seconds")?)?;
        touched.insert((id, (time / 60 * 60) as i64));
        let scale = scales.get(&id).ok_or("unknown pool in stored swap")?;
        last.entry(id)
            .and_modify(|t: &mut u64| *t = (*t).max(time))
            .or_insert(time);
        if rollback || scale.is_some() {
            for (name, len) in INTERVALS {
                keys.insert((id, name, time / len * len, len));
            }
        }
    }
    let (ids, seconds): (Vec<_>, Vec<_>) = touched.into_iter().unzip();
    if rollback {
        // The bounds repeat the keys so that no other compressed segment is unpacked to look for them.
        windows::unpack(db).await?;
        sqlx::query(
            "DELETE FROM market.swap_minutes m USING unnest($1::bigint[],$2::bigint[]) k(id,at_s)
          WHERE m.pool_id=k.id AND m.starts_at=to_timestamp(k.at_s) AND m.pool_id=ANY($1)
            AND m.starts_at BETWEEN to_timestamp($3::bigint) AND to_timestamp($4::bigint)",
        )
        .bind(&ids)
        .bind(&seconds)
        .bind(seconds.iter().min())
        .bind(seconds.iter().max())
        .execute(&mut *db)
        .await?;
        // A rebuild folds only the 48 hours its frames read. Frames that now end in an earlier minute read further back.
        let (pools, newest): (Vec<_>, Vec<_>) =
            last.iter().map(|(&id, &at)| (id, at as i64)).unzip();
        sqlx::query(
            "UPDATE market.pool_due q SET rebuild_from_at='-infinity'
          FROM unnest($1::bigint[],$2::bigint[]) d(id,at_s) JOIN market.pools p ON p.pool_id=d.id
          JOIN asset.tokens a ON a.token_id=p.token0_id LEFT JOIN network.heads h ON h.chain_no=p.chain_no
          CROSS JOIN LATERAL (SELECT block_time AS at FROM market.swaps WHERE pool_id=d.id
            ORDER BY block_time DESC LIMIT 1) trade
          WHERE q.pool_id=d.id AND to_timestamp(d.at_s)>=interval '1 minute'+date_trunc('minute',
            CASE WHEN a.vm='evm' THEN greatest(h.latest_time,trade.at) ELSE trade.at END)",
        )
        .bind(pools)
        .bind(newest)
        .execute(&mut *db)
        .await?;
    }
    if !extend_coverage {
        sqlx::query("UPDATE market.pool_due SET window_at=now() WHERE pool_id=ANY($1)")
            .bind(&ids)
            .execute(&mut *db)
            .await?;
    }
    windows::replace_minutes(db, &ids, &seconds).await?;
    if extend_coverage {
        let spans:Vec<_>=last.into_iter().flat_map(|(id,t)|INTERVALS.map(|(name,len)|json!({"pool_id":id,"resolution":name,"seconds":len,"ends_at":t/len*len}))).collect();
        sqlx::query(include_str!("coverage.sql"))
            .bind(Value::Array(spans).to_string())
            .execute(&mut *db)
            .await?;
    }
    if keys.is_empty() {
        return Ok(());
    }
    let input = Value::Array(
        keys.into_iter()
            .map(|(id, res, t, len)| json!({"pool_id":id,"resolution":res,"bucket":t,"len":len}))
            .collect(),
    )
    .to_string();
    if rollback {
        for query in ["DELETE FROM market.candles_ltf c USING jsonb_to_recordset($1::jsonb) k(pool_id bigint,resolution text,bucket bigint)
 WHERE c.pool_id=k.pool_id AND c.resolution=k.resolution AND c.bucket=to_timestamp(k.bucket)",
 "DELETE FROM market.candles_htf c USING jsonb_to_recordset($1::jsonb) k(pool_id bigint,resolution text,bucket bigint)
 WHERE c.pool_id=k.pool_id AND c.resolution=k.resolution AND c.bucket=to_timestamp(k.bucket)"]{
 sqlx::query(query).bind(&input).execute(&mut *db).await?;
 }
    }
    let stored = sqlx::query(
        "SELECT s.pool_id,k.bucket,s.block_number,s.event_index,s.amount0::text,s.amount1::text,
 s.sqrt_price::text,s.reserve0::text,s.reserve1::text,s.active_bin_id
 FROM jsonb_to_recordset($1::jsonb) k(pool_id bigint,resolution text,bucket bigint)
 JOIN market.swaps s ON s.pool_id=k.pool_id AND s.block_time>=to_timestamp(k.bucket)
 AND s.block_time<to_timestamp(k.bucket+60) WHERE k.resolution='1m'",
    )
    .bind(&input)
    .fetch_all(&mut *db)
    .await?;
    let mut minutes = BTreeMap::<(i64, i64), Candle>::new();
    for r in stored {
        let id: i64 = r.try_get(0)?;
        let Some(&Some(scale)) = scales.get(&id) else {
            continue;
        };
        let rev = (u128::from(unsigned(r.try_get(2)?)?) << 32)
            | u128::from(
                u32::try_from(r.try_get::<i32, _>(3)?).map_err(|_| "negative event index")?,
            );
        let amounts = [number(r.try_get(4)?)?, number(r.try_get(5)?)?];
        let optional = |i: usize| -> Result<Option<Int>> {
            r.try_get::<Option<String>, _>(i)?.map(number).transpose()
        };
        let d = Draft {
            sqrt_price: optional(6)?,
            reserves: optional(7)?.zip(optional(8)?).map(|(a, b)| [a, b]),
            active_bin: r.try_get(9)?,
            ..Default::default()
        };
        if let Some(c) = Candle::from_swap(rev, &amounts, &d, scale)? {
            match minutes.entry((id, r.try_get(1)?)) {
                std::collections::btree_map::Entry::Occupied(mut entry) => {
                    entry.get_mut().merge(&c)?
                }
                std::collections::btree_map::Entry::Vacant(entry) => {
                    entry.insert(c);
                }
            }
        }
    }
    let mut bars = vec![];
    for ((id, t), c) in minutes {
        bars.push(json!({"pool_id":id,"bucket":t,"open":price_text(&c.open)?,"high":price_text(&c.high)?,
 "low":price_text(&c.low)?,"close":price_text(&c.close)?,"volume0":c.volume[0].to_string(),"volume1":c.volume[1].to_string(),"trades":c.trades}));
    }
    sqlx::query(replace!("candles_ltf","SELECT pool_id,'1m',to_timestamp(bucket),'swap','complete',open,high,low,close,volume0,volume1,trades,'none'
 FROM jsonb_to_recordset($1::jsonb) b(pool_id bigint,bucket bigint,open numeric,high numeric,low numeric,close numeric,volume0 numeric,volume1 numeric,trades integer)"))
 .bind(Value::Array(bars).to_string()).execute(&mut *db).await?;
    for query in [
        join_bars!("candles_ltf", "candles_ltf", "1m", "'5m','15m','30m'"),
        join_bars!("candles_htf", "candles_ltf", "1m", "'1h'"),
        join_bars!("candles_htf", "candles_htf", "1h", "'1d'"),
    ] {
        sqlx::query(query).bind(&input).execute(&mut *db).await?;
    }
    Ok(())
}
