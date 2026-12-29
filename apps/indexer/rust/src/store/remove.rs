use super::*;
use crate::{batch::Position, follow::Range};

pub async fn positions(
    db: &mut PgConnection,
    chain: i16,
    range: Range,
    directory: &Directory,
) -> Result<Vec<Position>> {
    let ids: Vec<_> = directory.values().map(|p| p.id).collect();
    let rows = sqlx::query(
        "SELECT block_number,block_hash::bytea,event_index,tx_hash::bytea,tx_index,
          (extract(epoch FROM block_time)*1000)::bigint FROM market.swaps
          WHERE chain_no=$1 AND block_number BETWEEN $2 AND $3 AND pool_id=ANY($4)",
    )
    .bind(chain)
    .bind(bigint(range.from)?)
    .bind(bigint(range.to)?)
    .bind(ids)
    .fetch_all(db)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(Position {
                height: row
                    .try_get::<i64, _>(0)?
                    .try_into()
                    .map_err(|_| "negative block")?,
                block_hash: row
                    .try_get::<Vec<u8>, _>(1)?
                    .try_into()
                    .map_err(|_| "bad block hash")?,
                index: row
                    .try_get::<i32, _>(2)?
                    .try_into()
                    .map_err(|_| "bad event index")?,
                tx: row
                    .try_get::<Vec<u8>, _>(3)?
                    .try_into()
                    .map_err(|_| "bad transaction hash")?,
                tx_index: row
                    .try_get::<i32, _>(4)?
                    .try_into()
                    .map_err(|_| "bad transaction index")?,
                time_ms: row
                    .try_get::<i64, _>(5)?
                    .try_into()
                    .map_err(|_| "negative time")?,
            })
        })
        .collect()
}

/// Caller supplies only receipt-disproved positions. Never remove any
/// event that is still within the reorg window or outside this audit.
pub(crate) async fn remove(
    db: &mut PgConnection,
    cursor: Cursor,
    range: Range,
    events: &[&Position],
    directory: &Directory,
    bound: u64,
) -> Result<Cursor> {
    let tip = cursor.tip.ok_or("missing checkpoint")?;
    let keep = tip.height.checked_sub(bound).ok_or("nothing final")?;
    let mut keys = Vec::new();
    for p in events {
        if !(range.from..=range.to.min(keep)).contains(&p.height) {
            return Err("event outside removal range".into());
        }
        keys.push(json!({"hash":bytes(&p.block_hash),"idx":p.index,"height":p.height}));
    }
    let mut tx = db.begin().await?;
    let next = cursor.cas(&mut tx, tip).await?;
    let deleted=sqlx::query("DELETE FROM market.swaps s USING jsonb_to_recordset($2::jsonb) k(hash bytea,idx integer,height bigint)
        WHERE chain_no=$1 AND s.block_number=k.height AND s.block_hash=k.hash AND s.event_index=k.idx
        RETURNING s.pool_id,s.block_number,s.event_index,floor(extract(epoch FROM s.block_time))::bigint AS seconds")
        .bind(cursor.chain).bind(Value::Array(keys).to_string()).fetch_all(&mut *tx).await?;
    fold::rebuild(&mut tx, directory, &deleted, true).await?;
    let mut newest = BTreeMap::new();
    for row in deleted {
        let id: i64 = row.try_get(0)?;
        let pos = (row.try_get::<i64, _>(1)?, row.try_get::<i32, _>(2)?);
        newest
            .entry(id)
            .and_modify(|held: &mut (i64, i32)| *held = (*held).max(pos))
            .or_insert(pos);
    }
    let changes: Vec<_> = newest
        .iter()
        .map(|(id, (height, index))| json!({"id":id,"height":height,"idx":index}))
        .collect();
    sqlx::query(include_str!("remove.sql"))
        .bind(cursor.chain)
        .bind(Value::Array(changes).to_string())
        .bind(bigint(keep)?)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE market.pool_due SET window_at=now() WHERE pool_id=ANY($1)")
        .bind(newest.keys().copied().collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    windows::refresh(db, cursor.chain).await?;
    Ok(next)
}
