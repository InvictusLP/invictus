//! A Solana cursor belongs to a pool, not the chain's EVM checkpoint.
//! State follows confirmed account reads. Only finalized slots supply swaps.
use super::*;
use crate::solana::{Scan, State};
use invictus_carbon_events::{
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
    revision: i64,
    pub signature: Option<String>,
}
impl Checkpoint {
    pub async fn open(db: &mut PgConnection, chain: i16, pool: &str) -> Result<Self> {
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,scope) VALUES ($1,'swaps',$2) ON CONFLICT DO NOTHING")
            .bind(chain).bind(pool).execute(&mut *db).await?;
        let row=sqlx::query("SELECT revision,cursor_hash::bytea FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps' AND scope=$2")
            .bind(chain).bind(pool).fetch_one(db).await?;
        let signature = row
            .try_get::<Option<Vec<u8>>, _>(1)?
            .map(|s| {
                if s.len() != 64 {
                    return Err("invalid signature checkpoint");
                }
                Ok(base58(&s))
            })
            .transpose()?;
        Ok(Self {
            chain,
            pool: pool.to_owned(),
            revision: row.try_get(0)?,
            signature,
        })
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
        let signature = decode::<64>(&advance.id)?;
        let mut swaps = vec![];
        for (s, hash, ms) in &scan.swaps {
            if s.pool != self.pool || s.slot > advance.slot {
                return Err("swap outside checkpoint".into());
            }
            let pool = directory.get(&s.pool).ok_or("unregistered pool")?;
            if s.sqrt_price.is_none()
                && s.reserve0.is_none()
                && !(s.active_bin_id.is_some() && bin_step.is_some())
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
            swaps.push(json!({"chain_no":self.chain,"pool_id":pool.id,"ms":ms,"block_number":s.slot,
                "block_hash":bytes(hash),"tx_hash":bytes(&decode::<64>(&s.signature)?),"tx_index":0,"event_index":s.ordinal,
                "event_ordinal":s.ordinal,"amount0":s.amount0,"amount1":s.amount1,"sqrt_price":root,"tick":s.tick,"liquidity":s.liquidity,
                "active_bin_id":s.active_bin_id,"reserve0":s.reserve0,"reserve1":s.reserve1,"fee_ppb":s.fee_ppb,"sender":sender,"decoder_rev":1}));
        }
        let mut tx = db.begin().await?;
        let revision=sqlx::query_scalar("UPDATE network.checkpoints SET cursor_block=$3,cursor_hash=$4,revision=revision+1,updated_at=clock_timestamp()
         WHERE chain_no=$1 AND dataset='swaps' AND scope=$2 AND revision=$5 RETURNING revision")
         .bind(self.chain).bind(&self.pool).bind(bigint(advance.slot)?).bind(signature.as_slice()).bind(self.revision).fetch_optional(&mut *tx).await?.ok_or(Error::Cas)?;
        if !swaps.is_empty() {
            let rows = sqlx::query(include_str!("insert.sql"))
                .bind(Value::Array(swaps).to_string())
                .fetch_all(&mut *tx)
                .await?;
            fold::rebuild(&mut tx, directory, &rows, false).await?;
        }
        tx.commit().await?;
        self.revision = revision;
        self.signature = Some(advance.id.clone());
        Ok(scan.swaps.len())
    }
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
