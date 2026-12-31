//! Catch up the Redis event writer after a restart or a successful rollback.
//! A failed pipeline leaves the exact invalidations owed by this chain in SQL.
use super::*;
use crate::publish::{self, Bar, Debts, LiveSwap, Port, Settings};
use alloy_primitives::hex;

fn natural(n: i64) -> Result<u64> {
    n.try_into()
        .map_err(|_| Error::Invalid("negative stored quantity"))
}

async fn bars(db: &mut PgConnection, pools: &mut BTreeMap<i64, publish::Pool<'_>>) -> Result<()> {
    let ids: Vec<_> = pools.keys().copied().collect();
    if ids.is_empty() {
        return Ok(());
    }
    let rows=sqlx::query("SELECT DISTINCT ON (pool_id,resolution) pool_id,resolution,extract(epoch FROM bucket)::bigint,
        open::text,high::text,low::text,close::text,volume0::text,volume1::text,trades::bigint
        FROM (SELECT * FROM market.candles_ltf WHERE pool_id=ANY($1) AND basis='swap'
        UNION ALL SELECT * FROM market.candles_htf WHERE pool_id=ANY($1) AND basis='swap') bars
        ORDER BY pool_id,resolution,bucket DESC").bind(ids).fetch_all(db).await?;
    for r in rows {
        let id: i64 = r.try_get(0)?;
        pools
            .get_mut(&id)
            .ok_or("unexpected candle pool")?
            .candles
            .push(Bar {
                interval: r.try_get(1)?,
                time: natural(r.try_get(2)?)?,
                quote: [r.try_get(3)?, r.try_get(4)?, r.try_get(5)?, r.try_get(6)?],
                volume: [r.try_get(7)?, r.try_get(8)?],
                trades: natural(r.try_get(9)?)?,
            });
    }
    Ok(())
}

pub async fn publish_batch(
    db: &mut PgConnection,
    directory: &Directory,
    batch: &Batch,
    settings: &Settings<'_>,
    port: &mut impl Port,
) -> Result<()> {
    let mut pools = BTreeMap::new();
    for (key, (at, draft)) in &batch.touched {
        let id = directory.get(key).ok_or("unknown touched pool")?.id;
        pools.insert(
            id,
            publish::Pool {
                id,
                revision: at.revision(),
                draft,
                swaps: vec![],
                candles: vec![],
            },
        );
    }
    for swap in &batch.swaps {
        let id = directory.get(&swap.pool).ok_or("unknown swap pool")?.id;
        pools
            .get_mut(&id)
            .ok_or("swap without state")?
            .swaps
            .push(swap.into());
    }
    bars(db, &mut pools).await?;
    settings.publish(port, &pools.into_values().collect::<Vec<_>>(), false)?;
    Ok(())
}

pub async fn reconcile(
    db: &mut PgConnection,
    cursor: Cursor,
    window: u64,
    settings: &Settings<'_>,
    port: &mut impl Port,
) -> Result<usize> {
    let chain = cursor.chain;
    let tip = cursor.tip.ok_or("no tip for reconciliation")?.height;
    let from = bigint(tip.saturating_sub(window))?;
    let mut debts = Debts::new();
    for row in
        sqlx::query("SELECT pool_id,block_number FROM market.pool_invalidations WHERE chain_no=$1")
            .bind(chain)
            .fetch_all(&mut *db)
            .await?
    {
        debts.insert(
            row.try_get(0)?,
            row.try_get::<Option<i64>, _>(1)?.map(natural).transpose()?,
        );
    }
    let owed: Vec<_> = debts.keys().copied().collect();
    let loaded = load(db, chain).await?;
    let keys: BTreeMap<_, _> = loaded.directory.iter().map(|(k, p)| (p.id, k)).collect();
    let ids: Vec<_> = keys.keys().copied().collect();
    let states = sqlx::query(
        "SELECT pool_id,revision::bigint FROM market.pool_state
            WHERE pool_id=ANY($1) AND (block_number>$2 OR pool_id=ANY($3))",
    )
    .bind(ids)
    .bind(from)
    .bind(&owed)
    .fetch_all(&mut *db)
    .await?;
    let mut pools = BTreeMap::new();
    for r in states {
        let id: i64 = r.try_get(0)?;
        let key = keys.get(&id).ok_or("unknown state pool")?;
        let draft = loaded.drafts.get(*key).ok_or("missing state")?;
        let revision = u128::from(natural(r.try_get(1)?)?);
        pools.insert(
            id,
            publish::Pool {
                id,
                revision,
                draft,
                swaps: vec![],
                candles: vec![],
            },
        );
    }
    let ids: Vec<_> = pools.keys().copied().collect();
    let swaps=sqlx::query("SELECT pool_id,block_number,event_index,extract(epoch FROM block_time)::bigint,
            amount0::text,amount1::text,tx_hash::bytea,sender::bytea FROM (
            SELECT *,row_number() OVER (PARTITION BY pool_id ORDER BY block_number DESC,event_index DESC) AS place
            FROM market.swaps WHERE chain_no=$1 AND pool_id=ANY($2) AND (block_number>$3 OR pool_id=ANY($4))
            ) recent WHERE place<=$5 ORDER BY pool_id,block_number,event_index")
        .bind(chain).bind(&ids).bind(from).bind(&owed).bind(publish::LIMIT as i64).fetch_all(&mut *db).await?;
    for row in swaps {
        let id: i64 = row.try_get(0)?;
        let block: i64 = row.try_get(1)?;
        let index: i32 = row.try_get(2)?;
        let sender: Option<Vec<u8>> = row.try_get(7)?;
        pools
            .get_mut(&id)
            .ok_or("missing swap state")?
            .swaps
            .push(LiveSwap {
                id: format!("{block}-{index}"),
                time: natural(row.try_get(3)?)?,
                amount0: row.try_get(4)?,
                amount1: row.try_get(5)?,
                tx_hash: hex::encode_prefixed(row.try_get::<Vec<u8>, _>(6)?),
                sender: sender.filter(|s| s.len() == 20).map(hex::encode_prefixed),
            });
    }
    bars(db, &mut pools).await?;
    settings.reconcile(port, &pools.into_values().collect::<Vec<_>>(), tip, &debts)?;
    if !owed.is_empty() {
        let blocks = debts
            .values()
            .map(|v| v.map(bigint).transpose())
            .collect::<Result<Vec<_>>>()?;
        sqlx::query("DELETE FROM market.pool_invalidations p USING unnest($2::bigint[],$3::bigint[]) AS seen(id,height)
        WHERE p.chain_no=$1 AND p.pool_id=seen.id AND p.block_number IS NOT DISTINCT FROM seen.height")
        .bind(chain).bind(&owed).bind(blocks).execute(db).await?;
    }
    Ok(ids.into_iter().chain(owed).collect::<BTreeSet<_>>().len())
}
