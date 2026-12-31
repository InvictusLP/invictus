//! Commit a complete block, or undo one hash, under the chain's writer lease.
use super::*;
use crate::store::slots;
use invictus_protocols::solana::base58;

impl Writer {
    pub(super) async fn refresh(
        &self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        from: u64,
        min: u64,
        clock: &Clock<'_>,
    ) -> Result<(), Error> {
        let mut after = 0_i64;
        loop {
            let ids:Vec<i64>=sqlx::query_scalar("SELECT s.pool_id FROM market.pool_state s JOIN market.pools p USING(pool_id)
                WHERE p.chain_no=$1 AND s.block_number >= $2 AND s.pool_id>$3 ORDER BY s.pool_id LIMIT 100")
                .bind(self.chain).bind(height(from)?).bind(after).fetch_all(&mut *db).await?;
            let Some(&last) = ids.last() else { break };
            after = last;
            let mut pools = Follower::new(self.chain);
            pools
                .select(
                    db,
                    NonZeroUsize::new(ids.len()).ok_or("empty batch")?,
                    Some(&ids),
                )
                .await?;
            let keys = pools.watched();
            if keys.len() != ids.len() {
                return Err("unknown pool during repair".into());
            }
            let fresh = rpc
                .confirmed(&keys, Some(min))
                .map_err(|_| "account repair failed")?;
            if fresh.slot < min || fresh.accounts.len() != keys.len() {
                return Err("stale account repair".into());
            }
            // The canonical write can have the same slot as the rejected one.
            sqlx::query("DELETE FROM market.pool_state WHERE pool_id=ANY($1)")
                .bind(&ids)
                .execute(&mut *db)
                .await?;
            let change = Poll {
                slot: Some(fresh.slot),
                degraded: false,
                failure: None,
                changed: keys
                    .into_iter()
                    .zip(fresh.accounts)
                    .map(|(k, a)| (k, fresh.slot, a))
                    .collect(),
            };
            let mut result = Outcome::default();
            pools
                .update(
                    db,
                    rpc,
                    &change,
                    &self.limits,
                    (&clock.now, &clock.owned),
                    &mut result,
                )
                .await?;
            if !result.refused.is_empty() {
                eprintln!(
                    "Solana account repair unavailable for {} pools",
                    result.refused.len()
                );
            }
        }
        Ok(())
    }

    pub(super) async fn undo(
        &self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        slot: u64,
        clock: &Clock<'_>,
    ) -> Result<(), Error> {
        if slot <= self.root {
            return Err("cannot undo finalized slot".into());
        }
        let mut tx = db.begin().await?;
        let h = height(slot)?;
        let Some(hash)=sqlx::query_scalar::<_,Vec<u8>>("DELETE FROM network.blocks WHERE chain_no=$1 AND block_number=$2 RETURNING block_hash::bytea")
            .bind(self.chain).bind(h).fetch_optional(&mut *tx).await? else{return Ok(())};
        let ids:Vec<i64>=sqlx::query_scalar("SELECT DISTINCT pool_id FROM market.swaps WHERE chain_no=$1 AND block_number=$2 AND block_hash=$3")
            .bind(self.chain).bind(h).bind(&hash).fetch_all(&mut *tx).await?;
        let mut pools = Follower::new(self.chain);
        if let Some(cap) = NonZeroUsize::new(ids.len()) {
            pools.select(&mut tx, cap, Some(&ids)).await?;
        }
        slots::remove_slot(&mut tx, self.chain, h, &hash, &pools.directory).await?;
        self.refresh(&mut tx, rpc, slot, self.tip.max(slot), clock)
            .await?;
        sqlx::query("UPDATE network.heads SET latest_block=b.block_number,safe_block=b.block_number,latest_time=b.block_time,updated_at=now()
            FROM (SELECT block_number,block_time FROM network.blocks WHERE chain_no=$1 ORDER BY block_number DESC LIMIT 1)b
            WHERE chain_no=$1 AND latest_block=$2").bind(self.chain).bind(h).execute(&mut *tx).await?;
        clock.check()?;
        tx.commit().await?;
        Ok(())
    }

    pub(super) async fn write(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        mut b: Block,
        finalized: bool,
        clock: &Clock<'_>,
    ) -> Result<(), Error> {
        clock.check()?;
        if b.slot <= self.root {
            return Ok(());
        }
        if !finalized
            && (b.slot.saturating_sub(self.root) > self.window.slots
                || self.rows.saturating_add(b.order.len()) > self.window.rows)
        {
            return Err("confirmed window full".into());
        }
        let mut outcome = Outcome::default();
        let mut scan = Scan {
            transaction_indices: std::mem::take(&mut b.order),
            ..Default::default()
        };
        let mut pages = Vec::new();
        for (program, rows) in b.groups {
            let &(variant, deployment) = self
                .programs
                .get(&program)
                .ok_or("unknown stream program")?;
            let keys = rows.iter().flat_map(|o| o.pools.keys().cloned()).collect();
            let candidates = discovery::prepare(
                rpc,
                variant,
                keys,
                b.slot,
                &rows,
                &mut outcome,
                Some(((b.hash, Some(b.time)), &self.follower)),
            )?;
            let last = rows.last().ok_or("empty block group")?;
            pages.push((
                deployment,
                candidates,
                Signature {
                    id: last.tx.signature.clone(),
                    slot: b.slot,
                    failed: false,
                },
            ));
        }
        let mut tx = db.begin().await?;
        let h = height(b.slot)?;
        let inserted = sqlx::query(
            "INSERT INTO network.blocks(chain_no,block_number,block_hash,parent_hash,block_time)
            VALUES($1,$2,$3,$4,to_timestamp($5::bigint)) ON CONFLICT DO NOTHING",
        )
        .bind(self.chain)
        .bind(h)
        .bind(b.hash.as_slice())
        .bind(b.previous.as_slice())
        .bind(height(b.time)?)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if inserted == 0 {
            let existing:Vec<u8>=sqlx::query_scalar("SELECT block_hash::bytea FROM network.blocks WHERE chain_no=$1 AND block_number=$2")
                .bind(self.chain).bind(h).fetch_one(&mut *tx).await?;
            if existing != b.hash {
                return Err("competing block".into());
            }
        }
        for (deployment, candidates, last) in pages {
            scan.advance = Some(last);
            discovery::persist(
                &mut tx,
                self.chain,
                deployment,
                candidates,
                &mut scan,
                finalized,
                &mut outcome,
            )
            .await?;
        }
        if !finalized && self.rows.saturating_add(outcome.swaps) > self.window.rows {
            return Err("confirmed row limit".into());
        }
        if outcome.registered > 0 {
            self.follower.watch(&mut tx, self.limits.cap).await?;
        }
        let changed = self
            .follower
            .watched()
            .into_iter()
            .filter_map(|k| b.accounts.remove(&k).map(|(_, a)| (k, b.slot, Some(a))))
            .collect::<Vec<_>>();
        if !changed.is_empty() {
            let change = Poll {
                changed,
                slot: Some(b.slot),
                failure: None,
                degraded: false,
            };
            self.follower
                .update(
                    &mut tx,
                    rpc,
                    &change,
                    &self.limits,
                    (&clock.now, &clock.owned),
                    &mut outcome,
                )
                .await?;
        }
        if !outcome.refused.is_empty() {
            eprintln!(
                "Solana block {} refused {} pools",
                b.slot,
                outcome.refused.len()
            );
        }
        sqlx::query("INSERT INTO network.heads(chain_no,latest_block,safe_block,latest_time) VALUES ($1,$2,$2,to_timestamp($3::bigint))
            ON CONFLICT(chain_no) DO UPDATE SET latest_block=excluded.latest_block,safe_block=excluded.safe_block,
            latest_time=excluded.latest_time,updated_at=now() WHERE heads.latest_block IS NULL OR heads.latest_block<excluded.latest_block")
            .bind(self.chain).bind(h).bind(height(b.time)?).execute(&mut *tx).await?;
        if finalized {
            self.advance(&mut tx, b.slot, b.hash).await?;
        }
        clock.check()?;
        tx.commit().await?;
        if finalized {
            self.root = b.slot;
            self.root_hash = b.hash;
        }
        if b.slot >= self.tip {
            self.tip = b.slot;
            self.tip_hash = b.hash;
        }
        if !finalized && inserted > 0 {
            self.rows += outcome.swaps;
        }
        Ok(())
    }

    pub(super) async fn advance(
        &self,
        db: &mut PgConnection,
        slot: u64,
        hash: [u8; 32],
    ) -> Result<(), Error> {
        let h = height(slot)?;
        let changed = sqlx::query(
            "UPDATE network.heads SET finalized_block=$2,updated_at=now()
            WHERE chain_no=$1 AND coalesce(finalized_block,0)=$3",
        )
        .bind(self.chain)
        .bind(h)
        .bind(height(self.root)?)
        .execute(&mut *db)
        .await?;
        if changed.rows_affected() != 1 {
            return Err(Error::Cas);
        }
        let rows = sqlx::query(
            "SELECT DISTINCT ON(s.pool_id) p.pool_ref::bytea,s.tx_hash::bytea
            FROM market.swaps s JOIN market.pools p USING(pool_id)
            WHERE s.chain_no=$1 AND s.block_number=$2 AND s.block_hash=$3
            ORDER BY s.pool_id,s.tx_index DESC,s.event_index DESC",
        )
        .bind(self.chain)
        .bind(h)
        .bind(hash.as_slice())
        .fetch_all(&mut *db)
        .await?;
        let mut scopes = Vec::new();
        let mut signatures = Vec::new();
        for row in rows {
            scopes.push(base58(&row.try_get::<Vec<u8>, _>(0)?));
            signatures.push(row.try_get::<Vec<u8>, _>(1)?);
        }
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block,cursor_hash,revision)
            SELECT $1,'swaps',scope,$2,signature,1 FROM unnest($3::text[],$4::bytea[]) x(scope,signature)
            ON CONFLICT(chain_no,dataset,scope) DO UPDATE SET cursor_block=$2,cursor_hash=excluded.cursor_hash,revision=checkpoints.revision+1,
            updated_at=now() WHERE checkpoints.cursor_block<$2").bind(self.chain).bind(h).bind(scopes).bind(signatures).execute(&mut *db).await?;
        sqlx::query("DELETE FROM network.blocks WHERE chain_no=$1 AND block_number<$2")
            .bind(self.chain)
            .bind(h)
            .execute(db)
            .await?;
        Ok(())
    }
}
