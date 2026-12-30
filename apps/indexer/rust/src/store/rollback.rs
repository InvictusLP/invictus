use super::*;
pub async fn rollback(
    db: &mut PgConnection,
    cursor: Cursor,
    to: Block,
    directory: &Directory,
) -> Result<(Cursor, Vec<i64>)> {
    if cursor.tip.is_none_or(|cp| to.height > cp.height) {
        return Err("invalid rollback height".into());
    }
    let height = bigint(to.height)?;
    let chain = cursor.chain;
    let mut tx = db.begin().await?;
    let next = cursor.cas(&mut tx, to).await?;
    let deleted=sqlx::query("DELETE FROM market.swaps WHERE chain_no=$1 AND block_number>$2 RETURNING pool_id,floor(extract(epoch FROM block_time))::bigint AS seconds")
 .bind(chain).bind(height).fetch_all(&mut *tx).await?;
    let mut affected: BTreeSet<i64> = sqlx::query_scalar(
        "DELETE FROM market.pool_reserves WHERE chain_no=$1 AND block_number>$2 RETURNING pool_id",
    )
    .bind(chain)
    .bind(height)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    for row in &deleted {
        affected.insert(row.try_get("pool_id")?);
    }
    // Count the logs of the new branch too.
    sqlx::query(
        "UPDATE network.quarantine SET raw=raw||jsonb_build_object('lastBlock',$2::bigint)
        WHERE chain_no=$1 AND reason='emitter-unanswered' AND (raw->>'lastBlock')::bigint>$2",
    )
    .bind(chain)
    .bind(height)
    .execute(&mut *tx)
    .await?;
    let known: BTreeSet<i64> = directory.values().map(|p| p.id).collect();
    if !affected.is_subset(&known) {
        return Err("unknown pool during rollback".into());
    }
    fold::rebuild(&mut tx, directory, &deleted, true).await?;
    // A rewind cannot leave a longer coverage interval than the retained trades prove.
    let pools: Vec<_> = affected.iter().copied().collect();
    for query in [
        "DELETE FROM market.candle_coverage c WHERE c.pool_id=ANY($1) AND c.source='indexer'
           AND NOT EXISTS(SELECT FROM market.swaps s WHERE s.pool_id=c.pool_id AND s.block_time>=c.starts_at+interval '1 minute')",
        "UPDATE market.candle_coverage c SET ends_at=least(c.ends_at,r.stop)
         FROM (SELECT id,date_trunc('minute',(SELECT block_time FROM market.swaps WHERE pool_id=id
                 ORDER BY block_time DESC LIMIT 1)) AS stop FROM unnest($1::bigint[]) id) r
         WHERE c.pool_id=r.id AND c.source='indexer' AND c.resolution='1m' AND c.starts_at<r.stop"
    ]{
       sqlx::query(query).bind(&pools).execute(&mut *tx).await?;
    }
    let removed=sqlx::query("DELETE FROM market.pool_depth_changes WHERE chain_no=$1 AND block_number>$2 RETURNING pool_id,(to_jsonb(pool_depth_changes)||jsonb_build_object('liquidity_delta',liquidity_delta::text))::text")
 .bind(chain).bind(height).fetch_all(&mut *tx).await?;
    let mut changes = vec![];
    let ids: Vec<_> = affected.iter().copied().collect();
    for row in removed {
        affected.insert(row.try_get(0)?);
        let change: Value = serde_json::from_str(&row.try_get::<String, _>(1)?)
            .map_err(|_| "invalid depth change")?;
        changes.push(change);
    }
    let changes = Value::Array(changes).to_string();
    sqlx::query(include_str!("rewind.sql"))
        .bind(&ids)
        .bind(height)
        .execute(&mut *tx)
        .await?;
    depth(&mut tx, &changes, Some(height)).await?;
    sqlx::query("UPDATE market.pool_state s SET block_number=$2,revision=$2::bigint*4294967296,
 liquidity=s.liquidity-coalesce(d.delta,0) FROM (
 SELECT p.pool_id,sum(c.liquidity_delta) FILTER(WHERE p.tick>=c.tick_lower AND p.tick<c.tick_upper) AS delta
 FROM jsonb_populate_recordset(NULL::market.pool_depth_changes,$1::jsonb)c JOIN market.pool_state p USING(pool_id)
 WHERE NOT (p.pool_id=ANY($3)) GROUP BY p.pool_id) d WHERE d.pool_id=s.pool_id")
 .bind(changes).bind(height).bind(ids).execute(&mut *tx).await?;
    // A block-pinned balance can have been read above the fork even if this
    // pool did not trade on the orphaned branch.
    let stale:Vec<i64>=sqlx::query_scalar("UPDATE market.pool_state s SET reserve0=NULL,reserve1=NULL
      FROM market.pool_due q WHERE q.pool_id=s.pool_id AND q.chain_no=$1 AND q.balance_block>$2 RETURNING s.pool_id")
      .bind(chain).bind(height).fetch_all(&mut *tx).await?;
    affected.extend(stale);
    let created: Vec<i64> = sqlx::query_scalar(
        "SELECT pool_id FROM market.pools WHERE chain_no=$1 AND created_block>$2",
    )
    .bind(chain)
    .bind(height)
    .fetch_all(&mut *tx)
    .await?;
    affected.extend(&created);
    // Every event that led to these pools is gone, and so is the block that
    // proved them. They are found again when they next emit.
    let observed: Vec<i64> = sqlx::query_scalar(
        "SELECT pool_id FROM market.pools WHERE chain_no=$1 AND created_block IS NULL AND observed_block>$2",
    )
    .bind(chain)
    .bind(height)
    .fetch_all(&mut *tx)
    .await?;
    affected.extend(&observed);
    let invalidated: Vec<_> = affected.into_iter().collect();
    sqlx::query("INSERT INTO market.pool_invalidations(chain_no,pool_id,block_number)
 SELECT $1,id,$2 FROM unnest($3::bigint[]) id ON CONFLICT(chain_no,pool_id) DO UPDATE SET block_number=
 CASE WHEN pool_invalidations.block_number IS NULL THEN NULL ELSE least(pool_invalidations.block_number,excluded.block_number) END")
 .bind(chain).bind(height).bind(&invalidated).execute(&mut *tx).await?;
    if !created.is_empty() {
        delete(&mut tx, &created).await?;
    }
    for id in observed {
        let mut attempt = tx.begin().await?;
        match delete(&mut attempt, &[id]).await {
            Ok(()) => attempt.commit().await?,
            // A position, a watchlist or an earlier swap still names the pool. It
            // stays, without the evidence this fork removed.
            Err(Error::Database(e))
                if e.as_database_error()
                    .is_some_and(|e| e.is_foreign_key_violation()) =>
            {
                attempt.rollback().await?;
                sqlx::query("UPDATE market.pools SET observed_block=NULL,verified_block=NULL,verified_hash=NULL WHERE pool_id=$1")
                    .bind(id).execute(&mut *tx).await?;
            }
            Err(e) => return Err(e),
        }
    }
    sqlx::query("UPDATE market.pool_due q SET window_at=now(),balance_block=NULL,
        trade_block=(SELECT s.block_number FROM market.swaps s JOIN market.pools p USING(pool_id)
          WHERE s.pool_id=q.pool_id AND p.family='tick' AND p.pool_model='contract' ORDER BY s.block_time DESC LIMIT 1)
        WHERE pool_id=ANY($1)").bind(&invalidated).execute(&mut *tx).await?;
    tx.commit().await?;
    windows::refresh(db, chain).await?;
    Ok((next, invalidated))
}

async fn delete(db: &mut PgConnection, pools: &[i64]) -> Result<()> {
    for query in [
        "DELETE FROM market.pool_days WHERE pool_id=ANY($1)",
        "DELETE FROM market.pool_reserves WHERE pool_id=ANY($1)",
        "DELETE FROM market.pool_depth_changes WHERE pool_id=ANY($1)",
        "DELETE FROM market.pool_depth WHERE pool_id=ANY($1)",
        "DELETE FROM market.pool_state WHERE pool_id=ANY($1)",
        "DELETE FROM market.pools WHERE pool_id=ANY($1)",
    ] {
        sqlx::query(query).bind(pools).execute(&mut *db).await?;
    }
    Ok(())
}
