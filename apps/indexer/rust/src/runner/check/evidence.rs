use super::*;
use alloy_primitives::hex;

impl Runner {
    pub(in crate::runner) fn replaced(
        &self,
        live: &mut Source<impl Endpoint>,
        fork: Block,
        head: Block,
    ) -> Result<BTreeSet<Key>> {
        let mut blocks = BTreeMap::new();
        for &(height, _, _) in self
            .pending
            .keys()
            .filter(|k| k.0 > fork.height && k.0 <= head.height)
        {
            if let std::collections::btree_map::Entry::Vacant(entry) = blocks.entry(height) {
                entry.insert(
                    live.fresh_header(height)
                        .map_err(|_| "rollback header unavailable")?
                        .block
                        .hash,
                );
            }
        }
        if !blocks.is_empty()
            && live
                .fresh_header(head.height)
                .map_err(|_| "rollback head unavailable")?
                .block
                != head
        {
            return Err("rollback head changed".into());
        }
        Ok(self
            .pending
            .keys()
            .filter(|k| blocks.get(&k.0).is_some_and(|hash| *hash != k.2))
            .copied()
            .collect())
    }

    pub(super) fn absent(
        &mut self,
        range: follow::Range,
        ours: &[Position],
        logs: &[Log],
        live: &mut Source<impl Endpoint>,
        other: &mut Source<impl Endpoint>,
        now: u64,
    ) -> Result<BTreeSet<Key>> {
        let present: BTreeSet<_> = ours
            .iter()
            .map(key)
            .chain(logs.iter().map(|l| key(&l.at)))
            .collect();
        let mut missing = self
            .pending
            .range_mut((range.from, 0, [0; 32])..=(range.to, u32::MAX, [255; 32]))
            .filter(|(k, _)| !present.contains(k))
            .collect::<Vec<_>>();
        missing.sort_by_key(|(_, (_, last))| *last);
        missing.truncate(MISSING_PER_STEP);
        for (_, (_, last)) in &mut missing {
            *last = now.saturating_add(1);
        }
        let txs = missing
            .iter()
            .filter_map(|(_, (tx, _))| *tx)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let replies = other
            .receipt_evidence(&txs)
            .map_err(|_| "receipt unavailable")?;
        let receipts: BTreeMap<_, _> = txs.into_iter().zip(replies).collect();
        let stored = ours
            .iter()
            .map(|p| ((p.tx, p.block_hash), p.height))
            .collect::<BTreeMap<_, _>>();
        let tip = self.cursor.tip.ok_or("missing tip")?;
        let mut done = BTreeSet::new();
        let mut headers = BTreeMap::new();
        for (k, (tx, _)) in missing {
            let moved = tx.and_then(|tx| {
                let receipt = receipts.get(&tx)?.as_ref()?;
                let hash = receipt.hash;
                let height = receipt
                    .height
                    .or_else(|| stored.get(&(tx, hash)).copied())?;
                (hash != k.2 && height <= tip.height).then_some(Block { height, hash })
            });
            let height = moved.map_or(k.0, |p| p.height);
            if let std::collections::btree_map::Entry::Vacant(entry) = headers.entry(height) {
                entry.insert(
                    live.fresh_header(height)
                        .map_err(|_| "missing audit header")?
                        .block
                        .hash,
                );
            }
            if moved.map_or(headers[&height] != k.2, |p| headers[&height] == p.hash) {
                done.insert(*k);
            }
        }
        if !done.is_empty()
            && live
                .fresh_header(tip.height)
                .map_err(|_| "audit tip unavailable")?
                .block
                != tip
        {
            return Err("audit tip changed".into());
        }
        Ok(done)
    }

    pub(super) async fn exclusions(
        &self,
        db: &mut PgConnection,
        logs: &[Log],
        foreign: &BTreeSet<Address>,
    ) -> Result<BTreeSet<Key>> {
        let mut candidates = BTreeMap::new();
        let mut rows = vec![];
        for log in logs {
            let k = key(&log.at);
            if !self.pending.contains_key(&k) {
                continue;
            }
            let manager = self
                .loaded
                .sources
                .get(&log.emitter)
                .filter(|s| s.ends_with("/poolManager"));
            let reason = if foreign.contains(&log.emitter) {
                "audit-unsupported-pool"
            } else if let Some(source) = manager {
                let decoded = decode(
                    BTreeMap::from([(log.emitter, source.clone())]),
                    vec![log.clone()],
                    &BTreeMap::new(),
                )?;
                if decoded.events.len() != 1 || log.topics.len() < 2 {
                    continue;
                }
                "audit-unregistered-singleton"
            } else {
                continue;
            };
            let id = format!("audit:{}:{}", hex::encode(k.2), k.1);
            candidates.insert(id.clone(), k);
            rows.push(serde_json::json!({"id":id,"reason":reason,"height":k.0,
                "emitter":hex::encode(log.emitter),"pool":log.topics.get(1).map(hex::encode),"manager":manager}));
        }
        if rows.is_empty() {
            return Ok(BTreeSet::new());
        }
        let mut tx = db.begin().await?;
        let revision: i64 = sqlx::query_scalar("SELECT revision FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps' AND scope='' FOR UPDATE")
            .bind(self.cursor.chain).fetch_one(&mut *tx).await?;
        if revision != self.cursor.revision {
            return Err(Error::Cas);
        }
        let saved: Vec<String> = sqlx::query_scalar(
            "INSERT INTO network.quarantine(chain_no,key,reason,raw)
             SELECT $1,j.id,j.reason,to_jsonb(j) FROM jsonb_to_recordset($2::jsonb)
             AS j(id text,reason text,height bigint,emitter text,pool text,manager text)
             WHERE j.reason='audit-unsupported-pool' OR (
                SELECT count(*)=1 AND count(p.pool_id)=0 AND bool_and(protocol.slug||'/'||v.slug||'/poolManager'=j.manager)
                FROM dex.contracts c JOIN dex.deployments d USING(deployment_id)
                JOIN dex.variants v USING(variant_id) JOIN dex.protocols protocol USING(protocol_id)
                LEFT JOIN market.pools p ON p.chain_no=$1 AND p.deployment_id=d.deployment_id AND p.pool_ref=decode(j.pool,'hex')
                WHERE d.chain_no=$1 AND d.vm='evm' AND c.role='pool_manager' AND c.address=decode(j.emitter,'hex')
             )
             ON CONFLICT(chain_no,key) DO UPDATE SET reason=excluded.reason,raw=excluded.raw RETURNING key")
            .bind(self.cursor.chain).bind(serde_json::Value::Array(rows).to_string()).fetch_all(&mut *tx).await?;
        tx.commit().await?;
        Ok(saved.iter().map(|id| candidates[id]).collect())
    }
}
