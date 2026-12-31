use super::*;
use alloy_primitives::hex;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Subject {
    tx: Hash,
    emitter: Address,
    pool: Vec<u8>,
    topic: Hash,
}
impl Subject {
    fn matches(&self, emitter: Address, topics: &[Hash]) -> bool {
        emitter == self.emitter
            && topics.first() == Some(&self.topic)
            && (self.pool.len() == 20 || topics.get(1).is_some_and(|id| self.pool == id.as_slice()))
    }
}

#[derive(Default)]
pub(super) struct Evidence {
    pub done: BTreeSet<String>,
    pub moves: Vec<Value>,
    pub missing: bool,
    pub unattempted: Vec<String>,
}
fn hash(row: &sqlx::postgres::PgRow, col: usize) -> Result<Hash> {
    row.try_get::<Vec<u8>, _>(col)?
        .try_into()
        .map_err(|_| "invalid audit hash".into())
}
impl Runner {
    pub(in crate::runner) async fn replaced(
        &self,
        db: &mut PgConnection,
        live: &mut Source<impl Endpoint>,
        fork: Block,
        head: Block,
    ) -> Result<Vec<String>> {
        let rows=sqlx::query("SELECT from_block,block_hash::bytea,work_id FROM network.audit_work
            WHERE chain_no=$1 AND kind IN ('event','destination') AND from_block>$2 AND from_block<=$3")
            .bind(self.cursor.chain).bind(fork.height as i64).bind(head.height as i64).fetch_all(db).await?;
        let mut blocks = BTreeMap::new();
        let mut done = vec![];
        for row in rows {
            let height = row.try_get::<i64, _>(0)? as u64;
            if let std::collections::btree_map::Entry::Vacant(entry) = blocks.entry(height) {
                entry.insert(
                    live.fresh_header(height)
                        .map_err(|_| "rollback header unavailable")?
                        .block
                        .hash,
                );
            }
            if blocks[&height] != hash(&row, 1)? {
                done.push(row.try_get(2)?);
            }
        }
        if !done.is_empty()
            && live
                .fresh_header(head.height)
                .map_err(|_| "rollback head unavailable")?
                .block
                != head
        {
            return Err("rollback head changed".into());
        }
        Ok(done)
    }
    pub(in crate::runner) async fn rewind(
        &mut self,
        db: &mut PgConnection,
        fork: Block,
        done: &[String],
    ) -> Result<()> {
        self.audit.frontier = self.audit.frontier.min(fork.height + 1);
        self.audit.guard(db, self.cursor).await?;
        sqlx::query("DELETE FROM network.audit_work WHERE chain_no=$1 AND work_id=ANY($2)")
            .bind(self.cursor.chain)
            .bind(done)
            .execute(&mut *db)
            .await?;
        sqlx::query("DELETE FROM network.audit_work WHERE chain_no=$1 AND kind='excluded' AND reason='disabled'
            AND from_block>$2").bind(self.cursor.chain).bind(fork.height as i64).execute(&mut *db).await?;
        sqlx::query(
            "UPDATE network.audit_work SET to_block=$2 WHERE chain_no=$1 AND kind='excluded'
            AND reason='disabled' AND to_block>$2",
        )
        .bind(self.cursor.chain)
        .bind(fork.height as i64)
        .execute(db)
        .await?;
        Ok(())
    }

    pub(super) async fn evidence(
        &self,
        db: &mut PgConnection,
        live: &mut Source<impl Endpoint>,
        other: &mut Source<impl Endpoint>,
        scan: &Scan<'_>,
        page: &Page,
        stored: &[Position],
    ) -> Result<Evidence> {
        let mut result = Evidence::default();
        let r = scan.range;
        let rows=sqlx::query("SELECT work_id,from_block,block_hash::bytea,log_index,tx_hash::bytea,emitter,pool_ref::bytea,topic::bytea,log_count
            FROM network.audit_work WHERE chain_no=$1 AND kind IN ('event','destination')
            AND from_block BETWEEN $2 AND $3 ORDER BY retry_at,work_id")
            .bind(self.cursor.chain).bind(r.from as i64).bind(r.to as i64).fetch_all(&mut *db).await?;
        if rows.is_empty() {
            return Ok(result);
        }
        let seen: BTreeMap<_, _> = page.logs.iter().map(|l| (key(&l.at), l)).collect();
        let ours: BTreeSet<_> = stored.iter().map(|p| (key(p), p.tx)).collect();
        let mut missing = BTreeMap::<(Subject, BlockKey), Vec<(String, i64)>>::new();
        let mut txs = BTreeSet::new();
        for row in rows {
            let id: String = row.try_get(0)?;
            let height = row.try_get::<i64, _>(1)? as u64;
            let block = hash(&row, 2)?;
            let subject = Subject {
                tx: hash(&row, 4)?,
                emitter: Address::from_slice(&row.try_get::<Vec<u8>, _>(5)?),
                pool: row.try_get(6)?,
                topic: hash(&row, 7)?,
            };
            if let Some(i) = row.try_get::<Option<i64>, _>(3)? {
                let k = (height, i as u32, block);
                if page
                    .skipped
                    .get(&k)
                    .is_some_and(|l| l.at.tx == subject.tx && subject.matches(l.emitter, &l.topics))
                {
                    result.done.insert(id);
                    continue;
                }
                if let Some(log) = seen.get(&k) {
                    if log.at.tx == subject.tx
                        && subject.matches(log.emitter, &log.topics)
                        && ours.contains(&(k, subject.tx))
                    {
                        result.done.insert(id);
                    }
                    continue;
                }
            }
            if missing.len() >= 3 && !missing.contains_key(&(subject.clone(), (height, block))) {
                result.unattempted.push(id);
                result.missing = true;
                continue;
            }
            txs.insert(subject.tx);
            missing
                .entry((subject, (height, block)))
                .or_default()
                .push((id, row.try_get::<Option<i64>, _>(8)?.unwrap_or(1)));
        }
        if missing.is_empty() {
            return Ok(result);
        }
        let txs = txs.into_iter().collect::<Vec<_>>();
        let replies = other
            .receipt_evidence(&txs)
            .map_err(|_| "receipt unavailable")?;
        let receipts: BTreeMap<_, _> = txs.into_iter().zip(replies).collect();
        let tip = self.cursor.tip.ok_or("missing tip")?;
        let mut checked = BTreeMap::new();
        let mut ids = vec![];
        for ((s, (height, old)), items) in missing {
            let receipt = receipts.get(&s.tx).and_then(Option::as_ref);
            let destination = receipt.and_then(|b| {
                b.height.or_else(|| {
                    stored
                        .iter()
                        .find(|p| p.tx == s.tx && p.block_hash == b.hash)
                        .map(|p| p.height)
                })
            });
            let target = destination.unwrap_or(height);
            if target > tip.height {
                result.missing = true;
                continue;
            }
            if let std::collections::btree_map::Entry::Vacant(entry) = checked.entry(target) {
                entry.insert(
                    live.fresh_header(target)
                        .map_err(|_| "canonical header unavailable")?
                        .block
                        .hash,
                );
            }
            let canonical = checked[&target];
            let count = items.iter().map(|(_, n)| n).sum::<i64>();
            let replaced = target == height && canonical != old;
            let Some(receipt) = receipt.filter(|b| b.hash == canonical) else {
                if replaced {
                    ids.extend(items.into_iter().map(|(id, _)| id));
                } else {
                    result.missing = true;
                }
                continue;
            };
            let matches = receipt
                .events
                .as_ref()
                .map(|logs| logs.iter().filter(|(a, t)| s.matches(*a, t)).count() as i64);
            let moved = old != canonical;
            let stored_indices:Vec<i32>=sqlx::query_scalar("SELECT DISTINCT s.event_index FROM market.swaps s
                JOIN market.pools p USING(chain_no,pool_id) LEFT JOIN dex.contracts c ON c.deployment_id=p.deployment_id
                 AND c.role='pool_manager' AND p.pool_model='singleton'
                WHERE s.chain_no=$1 AND s.block_number=$2 AND s.block_hash=$3 AND s.tx_hash=$4
                 AND p.pool_ref=$5 AND coalesce(c.address::bytea,p.pool_ref)=$6")
                .bind(self.cursor.chain).bind(target as i64).bind(canonical.as_slice()).bind(s.tx.as_slice())
                .bind(&s.pool).bind(s.emitter.as_slice()).fetch_all(&mut *db).await?;
            let stored_count = stored_indices
                .iter()
                .filter(|&&i| {
                    seen.get(&(target, i as u32, canonical))
                        .is_some_and(|l| l.at.tx == s.tx && s.matches(l.emitter, &l.topics))
                })
                .count() as i64;
            let destination_item = items.iter().any(|(id, _)| id.starts_with("destination:"));
            let decision =
                model::destination(moved, destination_item, count, matches, stored_count);
            if decision != model::Decision::Close {
                result.missing = true;
                let model::Decision::Transfer(required) = decision else {
                    continue;
                };
                result.moves.push(json!({"h":target,"hash":hex::encode(canonical),"tx":hex::encode(s.tx),
                    "a":hex::encode(s.emitter),"pool":hex::encode(s.pool),"topic":hex::encode(s.topic),"n":required}));
            }
            ids.extend(items.into_iter().map(|(id, _)| id));
        }
        if !ids.is_empty()
            && live
                .fresh_header(tip.height)
                .map_err(|_| "audit tip unavailable")?
                .block
                != tip
        {
            return Err("audit tip changed".into());
        }
        result.done.extend(ids);
        Ok(result)
    }
}
type BlockKey = (u64, Hash);
