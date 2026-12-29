//! Per-pool signature cursors advance only on finalized data. Confirmed
//! swaps carry the slot hash for rollback until the chain cursor catches up.
use super::*;
use crate::solana::{Scan, State};
use invictus_protocols::{
    Int,
    solana::{base58, from_base58},
};

fn decode<const N: usize>(text: &str) -> Result<[u8; N]> {
    if text.len() > N * 2 {
        return Err("oversized base58 value".into());
    }
    from_base58(text)
        .and_then(|b| b.try_into().ok())
        .ok_or(Error::Invalid("invalid base58 value"))
}
pub async fn states(db: &mut PgConnection, updates: &[State]) -> Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    let rows = updates.iter().map(State::row).collect::<Vec<_>>();
    sqlx::query(include_str!("states.sql"))
        .bind(serde_json::to_string(&rows).map_err(|_| "invalid state")?)
        .execute(db)
        .await?;
    Ok(())
}
#[derive(Clone)]
pub struct Checkpoint {
    chain: i16,
    pool: String,
    pub(crate) revision: i64,
    pub signature: Option<String>,
}
impl Checkpoint {
    pub async fn open(db: &mut PgConnection, chain: i16, pool: &str) -> Result<Self> {
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,scope) VALUES ($1,'swaps',$2) ON CONFLICT DO NOTHING")
            .bind(chain).bind(pool).execute(&mut *db).await?;
        Self::load(db, chain, pool).await?.ok_or(Error::Cas)
    }
    pub(crate) async fn load(
        db: &mut PgConnection,
        chain: i16,
        pool: &str,
    ) -> Result<Option<Self>> {
        let Some(row)=sqlx::query("SELECT revision,cursor_hash::bytea FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps' AND scope=$2")
            .bind(chain).bind(pool).fetch_optional(db).await? else {return Ok(None)};
        let signature = row
            .try_get::<Option<Vec<u8>>, _>(1)?
            .map(|s| {
                if s.len() != 64 {
                    return Err("invalid signature checkpoint");
                }
                Ok(base58(&s))
            })
            .transpose()?;
        Ok(Some(Self {
            chain,
            pool: pool.to_owned(),
            revision: row.try_get(0)?,
            signature,
        }))
    }
    pub(crate) async fn anchor(
        db: &mut PgConnection,
        chain: i16,
        scope: &str,
        first: &crate::solana::Signature,
    ) -> Result<Self> {
        let raw = decode::<64>(&first.id)?;
        let inserted = sqlx::query(
            "INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block,cursor_hash)
            VALUES ($1,'swaps',$2,$3,$4) ON CONFLICT DO NOTHING RETURNING revision",
        )
        .bind(chain)
        .bind(scope)
        .bind(bigint(first.slot)?)
        .bind(raw.as_slice())
        .fetch_optional(db)
        .await?
        .ok_or(Error::Cas)?;
        Ok(Self {
            chain,
            pool: scope.to_owned(),
            revision: inserted.try_get(0)?,
            signature: Some(first.id.clone()),
        })
    }
    pub(crate) async fn advance(
        &self,
        db: &mut PgConnection,
        advance: &crate::solana::Signature,
    ) -> Result<i64> {
        let signature = decode::<64>(&advance.id)?;
        let revision=sqlx::query_scalar("UPDATE network.checkpoints SET cursor_block=$3,cursor_hash=$4,revision=revision+1,updated_at=clock_timestamp()
         WHERE chain_no=$1 AND dataset='swaps' AND scope=$2 AND revision=$5 RETURNING revision")
         .bind(self.chain).bind(&self.pool).bind(bigint(advance.slot)?).bind(signature.as_slice()).bind(self.revision).fetch_optional(db).await?.ok_or(Error::Cas)?;
        Ok(revision)
    }
    pub async fn write(
        &mut self,
        db: &mut PgConnection,
        directory: &Directory,
        scan: &Scan,
        bin_step: Option<u16>,
    ) -> Result<usize> {
        if scan.gap {
            return Err("unproven signature continuity".into());
        }
        let advance = scan.advance.as_ref().ok_or("no completed signature")?;
        let mut tx = db.begin().await?;
        let revision = self.advance(&mut tx, advance).await?;
        head(&mut tx, self.chain, scan, advance.slot).await?;
        insert(&mut tx, self.chain, directory, scan, |key| {
            if key != self.pool {
                return Err("swap outside checkpoint".into());
            }
            Ok(bin_step)
        })
        .await?;
        tx.commit().await?;
        self.revision = revision;
        self.signature = Some(advance.id.clone());
        Ok(scan.swaps.len())
    }
}

/// The head as one pool's finalized scan knows it. The block stream writes its own, which can also be confirmed only.
async fn head(db: &mut PgConnection, chain: i16, scan: &Scan, slot: u64) -> Result<()> {
    // Independent finalized scans may complete out of order. Never pair an earlier swap time with a later slot.
    let ms = scan
        .swaps
        .iter()
        .find(|(s, _, _)| s.slot == slot)
        .map(|(_, _, ms)| bigint(*ms))
        .transpose()?;
    sqlx::query("INSERT INTO network.heads AS h(chain_no,latest_block,safe_block,finalized_block,latest_time)
        VALUES($1,$2,$2,$2,timestamptz 'epoch'+$3::bigint*interval '1 millisecond')
        ON CONFLICT(chain_no) DO UPDATE SET latest_block=excluded.latest_block,safe_block=excluded.safe_block,
        finalized_block=excluded.finalized_block,latest_time=excluded.latest_time,updated_at=clock_timestamp()
        WHERE h.latest_block IS NULL OR h.latest_block<excluded.latest_block OR
          (h.latest_block=excluded.latest_block AND h.latest_time IS NULL AND excluded.latest_time IS NOT NULL)")
        .bind(chain).bind(bigint(slot)?).bind(ms).execute(db).await?;
    Ok(())
}

pub(crate) async fn insert(
    db: &mut PgConnection,
    chain: i16,
    directory: &Directory,
    scan: &Scan,
    step: impl Fn(&str) -> Result<Option<u16>>,
) -> Result<()> {
    let advance = scan.advance.as_ref().ok_or("no completed signature")?;
    let mut swaps = vec![];
    for (s, hash, ms) in &scan.swaps {
        if s.slot > advance.slot {
            return Err("swap outside checkpoint".into());
        }
        let step_for_pool = step(&s.pool)?;
        let pool = directory.get(&s.pool).ok_or("unregistered pool")?;
        if s.sqrt_price.is_none()
            && s.reserve0.is_none()
            && !(s.active_bin_id.is_some() && step_for_pool.is_some())
        {
            return Err("swap has no price".into());
        }
        if s.reserve0.is_some() != s.reserve1.is_some() {
            return Err("incomplete reserves".into());
        }
        let root = s
            .sqrt_price
            .as_deref()
            .map(|n| {
                n.parse::<Int>()
                    .map(|x| (x << 32usize).to_string())
                    .map_err(|_| "invalid price")
            })
            .transpose()?;
        let sender = s
            .sender
            .as_deref()
            .map(decode::<32>)
            .transpose()?
            .map(|b| bytes(&b));
        let index = scan
            .transaction_indices
            .get(&s.signature)
            .copied()
            .unwrap_or_default();
        let ordinal = u16::try_from(s.ordinal).map_err(|_| "event index overflow")?;
        let event_index = index
            .checked_mul(1 << 16)
            .and_then(|i| i.checked_add(i32::from(ordinal)))
            .ok_or("transaction index overflow")?;
        swaps.push(json!({"chain_no":chain,"pool_id":pool.id,"ms":ms,"block_number":s.slot,
                "block_hash":bytes(hash),"tx_hash":bytes(&decode::<64>(&s.signature)?),"tx_index":index,"event_index":event_index,
                "event_ordinal":s.ordinal,"amount0":s.amount0,"amount1":s.amount1,"sqrt_price":root,"tick":s.tick,"liquidity":s.liquidity,
                "active_bin_id":s.active_bin_id,"reserve0":s.reserve0,"reserve1":s.reserve1,"fee_ppb":s.fee_ppb,"sender":sender,"decoder_rev":1}));
    }
    if !swaps.is_empty() {
        let input = Value::Array(swaps).to_string();
        let rows = sqlx::query(include_str!("insert.sql"))
            .bind(&input)
            .fetch_all(&mut *db)
            .await?;
        // An ordinal collision across programs must never advance a cursor
        // for a different pool. Exact replays still match the stored row.
        let missing:bool=sqlx::query_scalar("SELECT EXISTS (
          SELECT FROM jsonb_to_recordset($1::jsonb) j(chain_no smallint,ms bigint,block_hash bytea,tx_hash bytea,event_ordinal integer,pool_id bigint)
          WHERE NOT EXISTS(SELECT FROM market.swaps s WHERE s.chain_no=j.chain_no
            AND s.block_time=timestamptz 'epoch'+j.ms*interval '1 millisecond'
            AND s.block_hash=j.block_hash AND s.tx_hash=j.tx_hash
            AND s.event_ordinal=j.event_ordinal AND s.pool_id=j.pool_id))")
          .bind(&input).fetch_one(&mut *db).await?;
        if missing {
            return Err("Solana swap identity conflict".into());
        }
        fold::rebuild(db, directory, &rows, false).await?;
    }
    Ok(())
}

/// Rebuild the same candle buckets as the EVM rollback, scoped to exactly one fork slot.
pub(crate) async fn remove_slot(
    db: &mut PgConnection,
    chain: i16,
    slot: i64,
    hash: &[u8],
    directory: &Directory,
) -> Result<()> {
    let rows = sqlx::query(
        "DELETE FROM market.swaps WHERE chain_no=$1 AND block_number=$2 AND block_hash=$3
        RETURNING pool_id,floor(extract(epoch FROM block_time))::bigint AS seconds",
    )
    .bind(chain)
    .bind(slot)
    .bind(hash)
    .fetch_all(&mut *db)
    .await?;
    fold::rebuild(db, directory, &rows, true).await?;
    let ids: Vec<_> = directory.values().map(|p| p.id).collect();
    // A removed swap may have closed a bucket. Clip only this writer's
    // ranges to the remaining tip, preserving the lower retention boundary.
    let (resolutions, seconds): (Vec<_>, Vec<_>) = crate::candles::INTERVALS
        .into_iter()
        .map(|(name, len)| (name, len as i64))
        .unzip();
    sqlx::query(
        "WITH affected AS (
            SELECT p.id,extract(epoch FROM (SELECT max(block_time) FROM market.swaps s
                WHERE s.pool_id=p.id)) AS last_at FROM unnest($1::bigint[]) p(id)
        ), clipped AS (
            DELETE FROM market.candle_coverage c USING affected a,unnest($2::text[],$3::bigint[]) i(res,len)
            WHERE c.pool_id=a.id AND c.resolution=i.res AND c.source='indexer'
            AND (a.last_at IS NULL OR c.ends_at>to_timestamp(floor(a.last_at/i.len)*i.len))
            RETURNING c.pool_id,c.resolution,c.starts_at,to_timestamp(floor(a.last_at/i.len)*i.len) AS until
        )
        INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
        SELECT pool_id,resolution,starts_at,until,'swap','indexer' FROM clipped WHERE starts_at<until",
    )
    .bind(&ids).bind(resolutions).bind(seconds).execute(&mut *db).await?;
    sqlx::query(
        "WITH changed AS (
        INSERT INTO market.pool_invalidations(chain_no,pool_id,block_number)
        SELECT $1,id,NULL FROM unnest($2::bigint[]) id
        ON CONFLICT(chain_no,pool_id) DO UPDATE SET block_number=NULL RETURNING pool_id)
        INSERT INTO system.outbox(topic,key,payload)
        SELECT 'swap',pool_id::text||'/'||$3::bigint::text,
        jsonb_build_object('poolId',pool_id::text,'blockNumber',$3::bigint::text) FROM changed",
    )
    .bind(chain)
    .bind(ids)
    .bind(slot)
    .execute(db)
    .await?;
    Ok(())
}
pub async fn depths(db: &mut PgConnection, updates: &[crate::solana::depth::Depth]) -> Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    let rows = updates.iter().map(|d| d.row()).collect::<Vec<_>>();
    sqlx::query("INSERT INTO market.pool_depth(pool_id,grid,active_id,block_number,points,state,reason,revision)
        SELECT pool_id,grid,active_id,block_number,points,state,reason,revision
        FROM jsonb_populate_recordset(NULL::market.pool_depth,$1::jsonb)
        ON CONFLICT(pool_id) DO UPDATE SET grid=excluded.grid,active_id=excluded.active_id,
        block_number=excluded.block_number,points=excluded.points,state=excluded.state,reason=excluded.reason,
        revision=excluded.revision")
        .bind(serde_json::to_string(&rows).map_err(|_|"invalid depth")?).execute(db).await?;
    Ok(())
}
