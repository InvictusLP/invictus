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
    let known: BTreeSet<i64> = directory.values().map(|p| p.id).collect();
    if !affected.is_subset(&known) {
        return Err("unknown pool during rollback".into());
    }
    fold::rebuild(&mut tx, directory, &deleted, true).await?;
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
    let created: Vec<i64> = sqlx::query_scalar(
        "SELECT pool_id FROM market.pools WHERE chain_no=$1 AND created_block>$2",
    )
    .bind(chain)
    .bind(height)
    .fetch_all(&mut *tx)
    .await?;
    affected.extend(&created);
    let invalidated: Vec<_> = affected.into_iter().collect();
    sqlx::query("INSERT INTO market.pool_invalidations(chain_no,pool_id,block_number)
 SELECT $1,id,$2 FROM unnest($3::bigint[]) id ON CONFLICT(chain_no,pool_id) DO UPDATE SET block_number=
 CASE WHEN pool_invalidations.block_number IS NULL THEN NULL ELSE least(pool_invalidations.block_number,excluded.block_number) END")
 .bind(chain).bind(height).bind(&invalidated).execute(&mut *tx).await?;
    if !created.is_empty() {
        for query in [
            "DELETE FROM market.pool_days WHERE pool_id=ANY($1)",
            "DELETE FROM market.pool_reserves WHERE pool_id=ANY($1)",
            "DELETE FROM market.pool_depth_changes WHERE pool_id=ANY($1)",
            "DELETE FROM market.pool_depth WHERE pool_id=ANY($1)",
            "DELETE FROM market.pool_state WHERE pool_id=ANY($1)",
            "DELETE FROM market.pools WHERE pool_id=ANY($1)",
        ] {
            sqlx::query(query).bind(&created).execute(&mut *tx).await?;
        }
    }
    tx.commit().await?;
    Ok((next, invalidated))
}
