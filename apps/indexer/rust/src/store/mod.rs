//! Postgres fencing and transactional market writes. The caller supplies the
//! indexer-role connection and the directory for precisely one chain.
use crate::{
    batch::{Batch, Draft},
    candles::Scale,
    fork::Block,
};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, Row};
use std::collections::{BTreeMap, BTreeSet};
pub(crate) mod balances;
mod fold;
pub mod windows;
pub use fold::{owed, refold};
mod live;
pub use live::{publish_batch, reconcile};
mod load;
mod register;
pub use load::{Loaded, load};
pub use register::register;
pub(crate) use register::{Observation, observe, persist};
mod remove;
pub(crate) use remove::{positions, remove};
mod rollback;
mod skipped;
pub(crate) use skipped::{Skipped, skip};
pub mod slots;
pub use rollback::rollback;
async fn depth(db: &mut PgConnection, changes: &str, fork: Option<i64>) -> Result<()> {
    let valid: bool = sqlx::query_scalar(include_str!("depth.sql"))
        .bind(changes)
        .bind(fork)
        .fetch_one(db)
        .await?;
    if !valid {
        return Err("tick net out of range".into());
    }
    Ok(())
}

#[derive(Debug)]
pub enum Error {
    Database(sqlx::Error),
    Cas,
    Invalid(&'static str),
}
impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Database(e)
    }
}
impl From<&'static str> for Error {
    fn from(e: &'static str) -> Self {
        Self::Invalid(e)
    }
}
type Result<T> = std::result::Result<T, Error>;

pub struct Lease<'a> {
    pub scope: &'a str,
    pub holder: &'a str,
}
impl Lease<'_> {
    pub async fn acquire(
        &self,
        db: &mut PgConnection,
        ttl_ms: std::num::NonZeroU32,
    ) -> Result<bool> {
        Ok(sqlx::query(
            "INSERT INTO system.indexer_lease(kind,scope,holder,expires_at)
 VALUES ('indexer',$1,$2,clock_timestamp()+$3::bigint*interval '1 millisecond')
 ON CONFLICT(kind,scope) DO UPDATE SET holder=excluded.holder,
 expires_at=clock_timestamp()+$3::bigint*interval '1 millisecond'
 WHERE system.indexer_lease.expires_at < clock_timestamp()",
        )
        .bind(self.scope)
        .bind(self.holder)
        .bind(i64::from(ttl_ms.get()))
        .execute(db)
        .await?
        .rows_affected()
            == 1)
    }
    pub async fn renew(&self, db: &mut PgConnection, ttl_ms: std::num::NonZeroU32) -> Result<bool> {
        Ok(sqlx::query("UPDATE system.indexer_lease SET expires_at=clock_timestamp()+$3::bigint*interval '1 millisecond'
 WHERE kind='indexer' AND scope=$1 AND holder=$2 AND expires_at>clock_timestamp()")
 .bind(self.scope).bind(self.holder).bind(i64::from(ttl_ms.get())).execute(db).await?.rows_affected()==1)
    }
    pub async fn release(&self, db: &mut PgConnection) -> Result<()> {
        sqlx::query(
            "UPDATE system.indexer_lease SET expires_at=clock_timestamp()
 WHERE kind='indexer' AND scope=$1 AND holder=$2",
        )
        .bind(self.scope)
        .bind(self.holder)
        .execute(db)
        .await?;
        Ok(())
    }
}
#[derive(Debug, Clone, Copy)]
pub struct Cursor {
    pub chain: i16,
    pub revision: i64,
    pub tip: Option<Block>,
}
fn bigint(n: u64) -> Result<i64> {
    n.try_into()
        .map_err(|_| Error::Invalid("height exceeds Postgres bigint"))
}
impl Cursor {
    pub async fn take(db: &mut PgConnection, chain: i16) -> Result<Self> {
        let mut tx = db.begin().await?;
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,scope) VALUES ($1,'swaps','') ON CONFLICT DO NOTHING").bind(chain).execute(&mut *tx).await?;
        let row=sqlx::query("UPDATE network.checkpoints SET revision=revision+1,updated_at=clock_timestamp()
 WHERE chain_no=$1 AND dataset='swaps' AND scope='' RETURNING cursor_block::bigint,cursor_hash,revision::bigint").bind(chain).fetch_one(&mut *tx).await?;
        let hash: Option<Vec<u8>> = row.try_get(1)?;
        let tip = match hash {
            None => None,
            Some(bytes) => Some(Block {
                height: row
                    .try_get::<i64, _>(0)?
                    .try_into()
                    .map_err(|_| "negative height")?,
                hash: bytes.try_into().map_err(|_| "invalid checkpoint hash")?,
            }),
        };
        let cursor = Self {
            chain,
            revision: row.try_get(2)?,
            tip,
        };
        tx.commit().await?;
        Ok(cursor)
    }
    pub(crate) async fn cas(self, db: &mut PgConnection, tip: Block) -> Result<Self> {
        self.cas_at(db, tip, None).await
    }
    pub(crate) async fn cas_at(
        self,
        db: &mut PgConnection,
        tip: Block,
        ms: Option<u64>,
    ) -> Result<Self> {
        let revision = sqlx::query_scalar(include_str!("head.sql"))
            .bind(self.chain)
            .bind(self.revision)
            .bind(bigint(tip.height)?)
            .bind(tip.hash.as_slice())
            .bind(ms.map(bigint).transpose()?)
            .fetch_optional(db)
            .await?
            .ok_or(Error::Cas)?;
        Ok(Self {
            revision,
            tip: Some(tip),
            ..self
        })
    }
}
pub struct Pool {
    pub id: i64,
    pub scale: Option<Scale>,
}
pub type Directory = BTreeMap<String, Pool>;
fn fields(d: &Draft) -> Value {
    json!({"sqrt_price":d.sqrt_price.as_ref().map(ToString::to_string),"tick":d.tick,
 "liquidity":d.liquidity.as_ref().map(ToString::to_string),"active_bin_id":d.active_bin,
 "reserve0":d.reserves.as_ref().map(|r|r[0].to_string()),"reserve1":d.reserves.as_ref().map(|r|r[1].to_string())})
}
pub(crate) fn bytes(data: &[u8]) -> String {
    format!("\\x{}", alloy_primitives::hex::encode(data))
}
pub async fn flush(
    db: &mut PgConnection,
    cursor: Cursor,
    tip: Block,
    batch: &Batch,
    directory: &Directory,
    bound: u64,
) -> Result<Cursor> {
    flush_at(db, cursor, tip, None, batch, directory, bound).await
}
pub(crate) async fn flush_at(
    db: &mut PgConnection,
    cursor: Cursor,
    tip: Block,
    ms: Option<u64>,
    batch: &Batch,
    directory: &Directory,
    bound: u64,
) -> Result<Cursor> {
    if cursor.tip.is_some_and(|cp| cp.height > tip.height) {
        return Err("flush would rewind checkpoint".into());
    }
    let ms = ms.or_else(|| {
        batch
            .touched
            .values()
            .find(|(p, _)| p.height == tip.height && p.block_hash == tip.hash)
            .map(|(p, _)| p.time_ms)
    });
    let pool = |key: &str| directory.get(key).map(|p| p.id).ok_or("pool without a row");
    let keep = tip.height.saturating_sub(bound);
    let mut swaps = vec![];
    for e in &batch.swaps {
        let s = &e.data;
        let p = &e.at;
        let mut row = fields(&s.after);
        let mut info = json!({"chain_no":cursor.chain,"pool_id":pool(&e.pool)?,"ms":p.time_ms,"block_number":p.height,
 "block_hash":bytes(&p.block_hash),"tx_hash":bytes(&p.tx),"tx_index":p.tx_index,"event_index":p.index,
 "event_ordinal":u64::from(p.index)+1,"amount0":s.amounts[0].to_string(),"amount1":s.amounts[1].to_string(),
 "fee_ppb":s.fee_ppb,"sender":bytes(s.sender.as_slice()),"decoder_rev":1});
        row.as_object_mut()
            .ok_or("invalid swap")?
            .append(info.as_object_mut().ok_or("invalid metadata")?);
        swaps.push(row);
    }
    let mut states = vec![];
    for (key, (p, d)) in &batch.touched {
        let mut row = fields(d);
        row["pool_id"] = json!(pool(key)?);
        row["block_number"] = json!(p.height);
        row["ms"] = json!(p.time_ms);
        row["fee_ppb"] = json!(d.fee_ppb);
        row["extra"] = json!(d.extra);
        row["revision"] = json!(p.revision().to_string());
        states.push(row);
    }
    let mut changes = vec![];
    for e in &batch.liquidity {
        let id = pool(&e.pool)?;
        if e.at.height >= keep {
            if e.data.lower < invictus_protocols::tick::MIN_TICK
                || e.data.upper > invictus_protocols::tick::MAX_TICK
            {
                return Err("tick out of range".into());
            }
            changes.push(json!({"pool_id":id,"chain_no":cursor.chain,"block_number":e.at.height,
 "event_index":e.at.index,"tick_lower":e.data.lower,"tick_upper":e.data.upper,"liquidity_delta":e.data.delta.to_string()}));
        }
    }
    let syncs: Vec<_> = batch
        .reserves
        .iter()
        .filter_map(|e| {
            Some(json!({"pool_id":directory.get(&e.pool)?.id,
 "chain_no":cursor.chain,"block_number":e.at.height,"ms":e.at.time_ms,"event_index":e.at.index,
 "reserve0":e.data[0].to_string(),"reserve1":e.data[1].to_string()}))
        })
        .collect();
    let mut tx = db.begin().await?;
    let next = cursor.cas_at(&mut tx, tip, ms).await?;
    let rows = sqlx::query(include_str!("insert.sql"))
        .bind(Value::Array(swaps).to_string())
        .fetch_all(&mut *tx)
        .await?;
    sqlx::query(include_str!("states.sql"))
        .bind(Value::Array(states).to_string())
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO market.pool_reserves SELECT r.* FROM jsonb_array_elements($1::jsonb) j
 CROSS JOIN LATERAL jsonb_populate_record(NULL::market.pool_reserves,j||jsonb_build_object('block_time',timestamptz 'epoch'+(j->>'ms')::bigint*interval '1 millisecond')) r ON CONFLICT DO NOTHING")
 .bind(Value::Array(syncs).to_string()).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM market.pool_reserves old WHERE old.chain_no=$1 AND old.block_number<$2 AND EXISTS
 (SELECT 1 FROM market.pool_reserves newer WHERE newer.pool_id=old.pool_id AND newer.block_number<$2 AND
 (newer.block_number,newer.event_index)>(old.block_number,old.event_index))").bind(cursor.chain).bind(bigint(keep)?).execute(&mut *tx).await?;
    fold::rebuild(&mut tx, directory, &rows, false).await?;
    depth(&mut tx, &Value::Array(changes).to_string(), None).await?;
    sqlx::query("DELETE FROM market.pool_depth_changes WHERE chain_no=$1 AND block_number<$2")
        .bind(cursor.chain)
        .bind(bigint(keep)?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(next)
}
