use super::*;
use alloy_primitives::hex;
use serde_json::{Value, json};

pub(super) struct Page {
    pub logs: Vec<Log>,
    pub found: BTreeMap<Address, crate::evm::Identity>,
    pub excluded: usize,
    pub unresolved: usize,
    pub skipped: BTreeMap<Key, Log>,
    pub overflow: bool,
}

fn bytes(b: &[u8]) -> String {
    format!("\\x{}", hex::encode(b))
}

impl Runner {
    pub(in crate::runner) async fn adopt(
        &self,
        db: &mut PgConnection,
        height: u64,
        directory: &store::Directory,
    ) -> Result<()> {
        sqlx::query(include_str!("adopt.sql"))
            .bind(self.cursor.chain)
            .bind(height as i64)
            .bind(directory.values().map(|pool| pool.id).collect::<Vec<_>>())
            .execute(&mut *db)
            .await?;
        self.compact(db, self.audit.span_limit).await?;
        Ok(())
    }

    pub(super) async fn classify(
        &mut self,
        db: &mut PgConnection,
        live: &mut Source<impl Endpoint>,
        page: &Scan<'_>,
        logs: Vec<Log>,
        ours: &[Position],
    ) -> Result<Page> {
        let stored: BTreeSet<_> = ours.iter().map(key).collect();
        let mut sources = self.loaded.sources.clone();
        let unknown = logs
            .iter()
            .filter(|l| {
                !self
                    .loaded
                    .directory
                    .contains_key(&hex::encode_prefixed(l.emitter))
            })
            .map(|l| l.emitter)
            .collect::<BTreeSet<_>>();
        let tip = self.cursor.tip.ok_or("missing tip")?;
        let check = live
            .resolve(&unknown, &mut sources, self.verification, tip, page.now)
            .map_err(|_| "verification unavailable")?;
        let mut candidates = Vec::new();
        let mut classified = Page {
            logs: vec![],
            excluded: 0,
            unresolved: 0,
            found: check.found,
            skipped: BTreeMap::new(),
            overflow: false,
        };
        for l in logs {
            if stored.contains(&key(&l.at)) {
                classified.logs.push(l);
                continue;
            }
            let manager = sources
                .get(&l.emitter)
                .is_some_and(|s| s.ends_with("/poolManager"));
            let pool = if manager {
                let source = &sources[&l.emitter];
                let decoded = decode(
                    BTreeMap::from([(l.emitter, source.clone())]),
                    vec![l.clone()],
                    &BTreeMap::new(),
                )?;
                if decoded.events.len() != 1 {
                    return Err("invalid singleton swap".into());
                }
                bytes(l.topics.get(1).ok_or("missing pool reference")?)
            } else {
                bytes(l.emitter.as_slice())
            };
            candidates.push((l, pool, manager));
        }
        if candidates.is_empty() {
            return Ok(classified);
        }
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        let ids: Vec<_> = candidates
            .iter()
            .map(|(l, pool, manager)| {
                json!({"a":bytes(l.emitter.as_slice()),"p":pool,
            "role":if *manager {sources.get(&l.emitter)}else{None},"h":l.at.height})
            })
            .collect();
        let statuses:Vec<(bool,bool)>=sqlx::query_as(
            "SELECT w.work_id IS NOT NULL,
             j.role IS NOT NULL AND (SELECT count(*)=1 AND count(p.pool_id)=0
              AND bool_and(protocol.slug||'/'||v.slug||'/poolManager'=j.role)
              FROM dex.contracts c JOIN dex.deployments d USING(deployment_id)
              JOIN dex.variants v USING(variant_id) JOIN dex.protocols protocol USING(protocol_id)
              LEFT JOIN market.pools p ON p.chain_no=$1 AND p.deployment_id=d.deployment_id AND p.pool_ref=j.p
              WHERE d.chain_no=$1 AND d.vm='evm' AND c.role='pool_manager' AND c.address=j.a)
             FROM ROWS FROM(jsonb_to_recordset($2::jsonb) AS (a bytea,p bytea,role text,h bigint)) WITH ORDINALITY AS j(a,p,role,h,ord)
             LEFT JOIN network.audit_work w ON w.chain_no=$1 AND w.kind='excluded'
             AND w.reason='disabled' AND w.emitter=j.a AND w.pool_ref=j.p AND w.from_block<=j.h
             AND (w.to_block IS NULL OR w.to_block>=j.h)
             ORDER BY ord")
            .bind(self.cursor.chain).bind(Value::Array(ids).to_string()).fetch_all(&mut *tx).await?;
        if statuses.len() != candidates.len() {
            return Err("ambiguous audit policy".into());
        }
        let mut rows = vec![];
        let mut new_keys = BTreeSet::new();
        let mut subjects = BTreeSet::new();
        for ((l, pool, _), (disabled, missing)) in candidates.into_iter().zip(statuses) {
            let a = l.emitter;
            let k = key(&l.at);
            let (kind, reason, pool) = if disabled {
                classified.excluded += 1;
                classified.skipped.insert(k, l);
                continue;
            } else if missing {
                ("excluded", "unregistered", Some(pool))
            } else if check.unanswered.contains(&a) {
                ("emitter", "unanswered", None)
            } else if check.unresolved.contains_key(&a) {
                ("event", "verification", Some(pool))
            } else if unknown.contains(&a) && !sources.contains_key(&a) {
                ("excluded", "foreign", None)
            } else {
                ("event", "receipt", Some(pool))
            };
            if kind == "event" {
                new_keys.insert(format!("event:{}:{}", hex::encode(k.2), k.1));
            } else {
                subjects.insert((kind, reason, a, pool.clone()));
            }
            rows.push(json!({"kind":kind,"reason":reason,"h":k.0,"i":k.1,"hash":bytes(&k.2),"tx":bytes(&l.at.tx),
                "emitter":bytes(a.as_slice()),"pool":pool,"topic":bytes(&l.topics[0])}));
            match reason {
                "receipt" => classified.logs.push(l),
                "unanswered" | "verification" => classified.unresolved += 1,
                _ => {
                    classified.excluded += 1;
                    classified.skipped.insert(k, l);
                }
            }
        }
        let existing: Vec<String> = sqlx::query_scalar(
            "SELECT work_id FROM network.audit_work WHERE chain_no=$1 AND work_id=ANY($2)",
        )
        .bind(self.cursor.chain)
        .bind(new_keys.iter().collect::<Vec<_>>())
        .fetch_all(&mut *tx)
        .await?;
        let overflow = !model::fits(
            page.keys,
            new_keys.len() - existing.len(),
            page.policy.hard_keys,
        );
        if overflow {
            self.audit.saturated = true;
            rows.retain(|row| row["kind"] != "event");
            self.dispute(&mut tx, page.range, "capacity", page.policy.max_spans)
                .await?;
            classified.overflow = true;
        }
        if !rows.is_empty() {
            sqlx::query(include_str!("record.sql"))
                .bind(self.cursor.chain)
                .bind(Value::Array(rows).to_string())
                .bind(page.after)
                .bind(page.advances(self.audit.frontier))
                .execute(&mut *tx)
                .await?;
        }
        let too_many = if subjects.is_empty() {
            false
        } else {
            sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM network.audit_work WHERE chain_no=$1
                AND (kind='emitter' OR kind='excluded' AND reason<>'disabled') GROUP BY kind,reason HAVING count(*)>$2)")
                .bind(self.cursor.chain).bind(page.policy.max_spans as i64).fetch_one(&mut *tx).await?
        };
        if too_many {
            tx.rollback().await?;
            self.mark_disputed(db, page, "emitter_limit").await?;
            return Err("audit capacity".into());
        }
        self.save_marker(&mut tx, Some(page.range.from)).await?;
        tx.commit().await?;
        Ok(classified)
    }
}
