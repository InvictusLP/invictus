//! Discover from finalized program signatures, independently of the capped account tail.
use super::{
    apply::{Outcome, Reads, Settings},
    register::{self, Registration},
    *,
};
use crate::{
    store::{self, Directory, Error, slots},
    swaps::Fees,
};
use invictus_protocols::{Variant, raydium::cpmm, solana::base58};
use sqlx::{Connection, PgConnection, Row};

pub struct Observed {
    pub tx: Transaction,
    pub time: Option<u64>,
    /// True for swaps, false for creation alone.
    pub pools: BTreeMap<String, bool>,
}

fn accounts(
    rpc: &mut impl Reads,
    keys: BTreeSet<String>,
    min: u64,
) -> Result<BTreeMap<String, Account>, &'static str> {
    let mut result = BTreeMap::new();
    for batch in keys.into_iter().collect::<Vec<_>>().chunks(100) {
        let read = rpc
            .confirmed(batch, Some(min))
            .map_err(|_| "account read failed")?;
        if read.slot < min || read.accounts.len() != batch.len() {
            return Err("inconsistent account page");
        }
        for (key, account) in batch.iter().zip(read.accounts) {
            if let Some(account) = account {
                result.insert(key.clone(), account);
            }
        }
    }
    Ok(result)
}

/// O(n log n) for n instructions in at most swapPages * swapPage signatures
/// per active program. Each program commits independently under its cursor CAS.
pub async fn discover(
    db: &mut PgConnection,
    chain: i16,
    rpc: &mut impl Reads,
    limits: &Settings,
    owned: impl Fn() -> bool,
) -> Result<Outcome, Error> {
    let mut result = Outcome::default();
    for (program, row) in register::deployments(db, chain).await? {
        let deployment: i32 = row.try_get(1)?;
        let variant = apply::variant(&row.try_get::<String, _>("slug")?)?;
        if variant.program().to_string() != program {
            return Err("wrong deployment program".into());
        }
        if !owned() {
            return Err("lost lease".into());
        }
        let scope = format!("program:{program}");
        let cursor = slots::Checkpoint::load(db, chain, &scope).await?;
        let mut scan = Scan::default();
        let boundary = cursor
            .as_ref()
            .and_then(|c| c.signature.as_deref().map(|s| (s, c.revision == 0)));
        let found = match signatures(
            &program,
            boundary,
            None,
            limits.page,
            limits.pages,
            rpc,
            &mut scan,
        ) {
            Ok(rows) if !scan.gap || !rows.is_empty() => rows,
            _ => {
                result.gaps.push(program);
                continue;
            }
        };
        let Some(first) = found.last() else { continue };
        // Revision zero is an inclusive anchor until the first successful commit.
        // A retry must still reach it even if newer signatures filled the page.
        let cursor = match cursor {
            Some(c) => c,
            None => slots::Checkpoint::anchor(db, chain, &scope, first).await?,
        };
        let advance = found.first().ok_or("empty signature page")?;
        scan.advance = Some(advance.clone());
        let rows = found.iter().rev().filter(|s| !s.failed).collect::<Vec<_>>();
        let observed = match rpc.observe(variant, &rows) {
            Ok(page)
                if page.len() == rows.len()
                    && page.iter().zip(&rows).all(|(o, s)| {
                        o.tx.signature == s.id && o.tx.slot == s.slot && !o.tx.failed
                    }) =>
            {
                page
            }
            _ => {
                result.gaps.push(program);
                continue;
            }
        };
        let mut keys: BTreeSet<_> = observed
            .iter()
            .flat_map(|o| o.pools.keys().cloned())
            .collect();
        let refs = keys
            .iter()
            .map(|key| register::address(key).ok_or("bad pool address"))
            .collect::<Result<Vec<_>, _>>()?;
        let known: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT pool_ref::bytea FROM market.pools
            WHERE deployment_id=$1 AND pool_ref=ANY($2::bytea[])",
        )
        .bind(deployment)
        .bind(&refs)
        .fetch_all(&mut *db)
        .await?;
        for key in known {
            keys.remove(&base58(&key));
        }
        let candidates = match prepare(
            rpc,
            variant,
            keys,
            advance.slot,
            &observed,
            &mut result,
            None,
        ) {
            Ok(c) => c,
            Err(reason) => {
                result.refused.push((program, reason.into()));
                continue;
            }
        };
        if !owned() {
            return Err("lost lease".into());
        }
        let mut tx = db.begin().await?;
        if scan.gap {
            let start: i64 = sqlx::query_scalar(
                "SELECT cursor_block FROM network.checkpoints
                 WHERE chain_no=$1 AND dataset='swaps' AND scope=$2",
            )
            .bind(chain)
            .bind(&scope)
            .fetch_one(&mut *tx)
            .await?;
            let end = i64::try_from(first.slot).map_err(|_| "slot overflow")?;
            result.gaps.push(program.clone());
            if end < start {
                // A stale RPC head cannot replace a newer checkpoint.
                continue;
            }
            // Slot boundaries are inclusive: a page can split a slot.
            sqlx::query(
                "INSERT INTO network.quarantine(chain_no,key,reason,raw)
                 VALUES ($1,$2,'solana-discovery-gap',$3::jsonb) ON CONFLICT DO NOTHING",
            )
            .bind(chain)
            .bind(format!("{scope}:{}", advance.id))
            .bind(serde_json::json!({"program":program,"fromSlot":start,"toSlot":end}).to_string())
            .execute(&mut *tx)
            .await?;
        }
        cursor.advance(&mut tx, advance).await?;
        persist(
            &mut tx,
            chain,
            deployment,
            candidates,
            &mut scan,
            true,
            &mut result,
        )
        .await?;
        if !owned() {
            return Err("lost lease".into());
        }
        tx.commit().await?;
    }
    Ok(result)
}

pub(super) async fn persist(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chain: i16,
    deployment: i32,
    candidates: Candidates,
    scan: &mut Scan,
    finalized: bool,
    result: &mut Outcome,
) -> Result<(), Error> {
    if !candidates.last.is_empty() {
        let refs = candidates
            .last
            .keys()
            .map(|key| register::address(key).ok_or("bad pool address"))
            .collect::<Result<Vec<_>, _>>()?;
        let reads = candidates
            .pools
            .iter()
            .map(|(key, pool)| {
                let &(slot, created_ms) = candidates.first.get(key).ok_or("missing observation")?;
                Ok::<_, Error>(Registration {
                    key,
                    pool,
                    mints: &candidates.extra,
                    slot,
                    created_ms,
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let report = if reads.is_empty() {
            register::Report::default()
        } else {
            register::register_in(tx, chain, &reads).await?
        };
        let refused = report.refused.len();
        result.registered += report.inserted;
        result
            .refused
            .extend(report.refused.into_iter().map(|(k, r)| (k, r.to_owned())));
        let mut directory = Directory::new();
        let mut steps = BTreeMap::new();
        let ids=sqlx::query("SELECT p.pool_ref::bytea,p.pool_id,p.bin_step::int AS step,t0.decimals::int AS decimals0,t1.decimals::int AS decimals1
                FROM market.pools p JOIN asset.tokens t0 ON t0.token_id=p.token0_id JOIN asset.tokens t1 ON t1.token_id=p.token1_id
                WHERE p.deployment_id=$1 AND p.pool_ref=ANY($2::bytea[])")
                .bind(deployment).bind(&refs).fetch_all(&mut **tx).await?;
        for row in ids {
            let key = base58(&row.try_get::<Vec<u8>, _>(0)?);
            if !candidates.last.contains_key(&key) {
                continue;
            }
            let (step, scale) = apply::grid(&row)?;
            steps.insert(key.clone(), step);
            directory.insert(
                key,
                store::Pool {
                    id: row.try_get(1)?,
                    scale,
                },
            );
        }
        if directory.len() + refused != candidates.last.len() {
            return Err("registration did not resolve every pool".into());
        }
        scan.swaps = candidates
            .swaps
            .into_iter()
            .filter(|(s, _, _)| directory.contains_key(&s.pool))
            .collect();
        slots::insert(tx, chain, &directory, scan, |key| {
            steps.get(key).copied().ok_or("missing grid".into())
        })
        .await?;
        result.swaps += scan.swaps.len();
        if !finalized {
            return Ok(());
        }
        let checkpoints = directory
            .keys()
            .map(|key| {
                let (slot, signature) = candidates.last.get(key).ok_or("missing signature")?;
                let hash = invictus_protocols::solana::from_base58(signature)
                    .filter(|b| b.len() == 64)
                    .ok_or("invalid signature")?;
                Ok::<_, Error>(
                    serde_json::json!({"scope":key,"slot":slot,"hash":store::bytes(&hash)}),
                )
            })
            .collect::<Result<Vec<_>, _>>()?;
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block,cursor_hash,revision)
              SELECT $1,'swaps',scope,slot,hash,1 FROM jsonb_to_recordset($2::jsonb) j(scope text,slot bigint,hash bytea)
              ON CONFLICT DO NOTHING").bind(chain).bind(serde_json::Value::Array(checkpoints).to_string()).execute(&mut **tx).await?;
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Candidates {
    pools: BTreeMap<String, Account>,
    extra: BTreeMap<String, Account>,
    first: BTreeMap<String, (u64, Option<u64>)>,
    last: BTreeMap<String, (u64, String)>,
    pub(super) swaps: Vec<(Swap, [u8; 32], u64)>,
}

pub(super) fn prepare(
    rpc: &mut impl Reads,
    variant: Variant,
    keys: BTreeSet<String>,
    min: u64,
    observed: &[Observed],
    result: &mut Outcome,
    block: Option<(BlockInfo, &apply::Follower)>,
) -> Result<Candidates, &'static str> {
    let mut c = Candidates::default();
    let mut extra = BTreeSet::new();
    let mut configs = BTreeMap::new();
    let mut named = BTreeMap::new();
    let owner = variant.program().to_string();
    // A watched pool already proved its mint identities at registration.
    // CPMM still needs the current fee config to reconstruct its reserves.
    let mut tracked = BTreeMap::new();
    let mut keys = keys;
    if let Some((_, follower)) = block
        && variant != Variant::Cpmm
    {
        keys.retain(|key| {
            if let Some(mint) = follower.token0(key, variant) {
                tracked.insert(key.clone(), mint);
                return false;
            }
            true
        });
    }
    let mut pools = accounts(rpc, keys.clone(), min)?;
    for key in keys {
        let Some(pool) = pools.remove(&key) else {
            result.refused.push((key, "missing account".into()));
            continue;
        };
        if pool.owner != owner {
            result.refused.push((key, "unknown-program".into()));
            continue;
        }
        let Some(mints) = register::mints(&pool) else {
            result.refused.push((key, "undecodable".into()));
            continue;
        };
        extra.extend(mints.iter().cloned());
        named.insert(key.clone(), mints);
        if variant == Variant::Cpmm {
            let config = cpmm::decode_pool(pool.view(), &owner)?.amm_config;
            extra.insert(config.clone());
            configs.insert(key.clone(), config);
        }
        c.pools.insert(key, pool);
    }
    c.extra = accounts(rpc, extra, min)?;
    c.pools.retain(|key, _| {
        if named[key]
            .iter()
            .any(|mint| c.extra.get(mint).and_then(register::standard).is_none())
        {
            result
                .refused
                .push((key.clone(), "unknown-mint-owner".into()));
            return false;
        }
        true
    });
    let mut fees = BTreeMap::new();
    for (key, config) in configs {
        if !c.pools.contains_key(&key) {
            continue;
        }
        match c
            .extra
            .get(&config)
            .and_then(|a| cpmm::decode_config(a.view(), &owner).ok())
        {
            Some(rates) => {
                fees.insert(key, rates);
            }
            None => {
                c.pools.remove(&key);
                result.refused.push((key, "undecodable-config".into()));
            }
        }
    }
    let slots = observed
        .iter()
        .filter(|o| {
            o.pools
                .keys()
                .any(|key| c.pools.contains_key(key) || tracked.contains_key(key))
        })
        .map(|o| o.tx.slot)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    let info = match block {
        Some((info, _)) if slots.as_slice() == [min] => vec![Some(info)],
        Some(_) if !slots.is_empty() => return Err("unexpected block slot"),
        _ if slots.is_empty() => vec![],
        _ => rpc.blocks(&slots).map_err(|_| "block unavailable")?,
    };
    if info.len() != slots.len() {
        return Err("inconsistent block page");
    }
    let blocks = slots.into_iter().zip(info).collect::<BTreeMap<_, _>>();
    for o in observed {
        for (key, swap) in &o.pools {
            if !c.pools.contains_key(key) && !tracked.contains_key(key) {
                continue;
            }
            let slot = o.tx.slot;
            let (hash, time) = blocks
                .get(&slot)
                .copied()
                .flatten()
                .ok_or("missing block")?;
            let ms = time
                .or(o.time)
                .and_then(|s| s.checked_mul(1000))
                .ok_or("missing block time")?;
            c.first
                .entry(key.clone())
                .or_insert((slot, (!swap).then_some(ms)));
            c.last.insert(key.clone(), (slot, o.tx.signature.clone()));
            if !swap {
                continue;
            }
            let fees = fees.get(key).map(|rates| Fees {
                protocol_fee_rate: rates.protocol_fee_rate.to_string(),
                fund_fee_rate: rates.fund_fee_rate.to_string(),
            });
            let token0 = tracked
                .get(key)
                .map_or_else(|| named[key][0].clone(), |mint| (*mint).to_owned());
            let pool = Pool {
                address: key.clone(),
                variant,
                token0,
                fees,
            };
            let swaps = match extract(&pool, &o.tx) {
                Ok(rows) if !rows.is_empty() => rows,
                other => {
                    let reason = other.err().unwrap_or_else(|| "missing swap event".into());
                    result.refused.push((key.clone(), reason));
                    c.pools.remove(key);
                    tracked.remove(key);
                    c.last.remove(key);
                    continue;
                }
            };
            c.swaps.extend(swaps.into_iter().map(|s| (s, hash, ms)));
        }
    }
    c.swaps
        .retain(|(swap, _, _)| c.last.contains_key(&swap.pool));
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::solana::depth::{Arrays, Seed};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use serde_json::Value;
    struct Reader(BTreeMap<String, Account>);
    impl Arrays for Reader {
        fn read(&mut self, _: &str, _: &[Seed]) -> Result<Vec<Option<Account>>, &'static str> {
            unreachable!()
        }
    }
    impl Finalized for Reader {
        fn signatures(
            &mut self,
            _: &str,
            _: Option<&str>,
            _: usize,
            _: Option<u64>,
        ) -> Result<Vec<Signature>, String> {
            Ok(vec![Signature {
                id: "head".into(),
                slot: 42,
                failed: false,
            }])
        }
        fn transaction(&mut self, _: &Pool, _: &Signature) -> Result<TxRead, String> {
            unreachable!()
        }
        fn block(&mut self, _: u64) -> Result<Option<BlockInfo>, String> {
            Ok(Some(([1; 32], Some(1700000001))))
        }
    }
    impl Reads for Reader {
        fn observe(&mut self, _: Variant, _: &[&Signature]) -> Result<Vec<Observed>, String> {
            unreachable!()
        }
        fn confirmed(&mut self, keys: &[String], min: Option<u64>) -> Result<Accounts, String> {
            Ok(Accounts {
                slot: min.unwrap(),
                accounts: keys.iter().map(|k| self.0.get(k).cloned()).collect(),
            })
        }
    }
    #[test]
    fn program_overrun_preserves_the_newest_page_and_marks_a_gap() {
        let mut scan = Scan::default();
        let one = NonZeroUsize::MIN;
        let found = signatures(
            "program",
            Some(("old", false)),
            None,
            one,
            one,
            &mut Reader(BTreeMap::new()),
            &mut scan,
        )
        .unwrap();
        assert!(scan.gap);
        assert_eq!(found.first().map(|r| r.slot), Some(42));
    }
    #[test]
    fn closed_pool_and_bad_config_do_not_hide_a_recorded_swap() {
        let cpmm: Value = serde_json::from_str(include_str!(
            "../../../../../packages/protocols/tests/fixtures/raydium-cpmm-accounts.json"
        ))
        .unwrap();
        let key = cpmm["pool"].as_str().unwrap().to_owned();
        let account = |i: usize| Account {
            owner: cpmm["accounts"][i]["owner"].as_str().unwrap().into(),
            lamports: 1,
            data: STANDARD
                .decode(cpmm["accounts"][i]["data"].as_str().unwrap())
                .unwrap(),
        };
        let pool = account(0);
        let mut map = BTreeMap::new();
        for mint in register::mints(&pool).unwrap() {
            map.insert(mint, account(2));
        }
        let mut bad = pool.clone();
        bad.data[8..40].fill(7);
        map.insert(base58(&[7; 32]), pool.clone());
        map.insert(base58(&[8; 32]), bad);
        map.insert(base58(&[6; 32]), pool.clone());
        map.insert(key.clone(), pool);
        map.insert(cpmm["config"].as_str().unwrap().into(), account(1));
        let txs: Vec<Transaction> = serde_json::from_str(include_str!(
            "../../../tests/fixtures/solana-transactions.json"
        ))
        .unwrap();
        let tx = txs[2].clone();
        let keys = BTreeSet::from([
            key.clone(),
            base58(&[6; 32]),
            base58(&[8; 32]),
            base58(&[9; 32]),
        ]);
        let page = Observed {
            pools: keys.iter().map(|k| (k.clone(), true)).collect(),
            time: None,
            tx,
        };
        let mut report = Outcome::default();
        let prepared = prepare(
            &mut Reader(map),
            Variant::Cpmm,
            keys,
            page.tx.slot,
            &[page],
            &mut report,
            None,
        )
        .unwrap();
        assert_eq!(prepared.pools.keys().collect::<Vec<_>>(), [&key]);
        assert_eq!(prepared.swaps.len(), 1);
        for (n, reason) in [
            (9, "missing account"),
            (8, "undecodable-config"),
            (6, "missing swap event"),
        ] {
            assert!(report.refused.contains(&(base58(&[n; 32]), reason.into())));
        }
    }
}
