//! Follow confirmed account changes and finalize each pool's swap history
//! independently. The caller owns lease renewal and supplies the clock.
use super::{
    depth::{Arrays, Refresh, Target},
    *,
};
use crate::{
    candles::{BinStep, Scale},
    store::{self, Directory, Error, slots},
    swaps::Fees,
};
use invictus_protocols::{
    Variant,
    raydium::{clmm, cpmm},
    solana::base58,
};
use sqlx::{PgConnection, Row};
use std::num::NonZeroU64;
type Applied<T> = Result<T, Error>;

pub trait Reads: Finalized + Arrays {
    fn observe(
        &mut self,
        variant: Variant,
        rows: &[&Signature],
    ) -> Result<Vec<discovery::Observed>, String>;
    fn confirmed(&mut self, keys: &[String], min: Option<u64>) -> Result<Accounts, String>;
}
pub struct Settings {
    pub cap: NonZeroUsize,
    pub degraded_after: NonZeroUsize,
    pub reduced: NonZeroUsize,
    pub depth_ms: NonZeroU64,
    pub max_arrays: NonZeroUsize,
    pub page: NonZeroUsize,
    pub pages: NonZeroUsize,
    pub attempts: NonZeroUsize,
    pub retry_ms: NonZeroU64,
}
#[derive(Default)]
pub struct Outcome {
    pub registered: u64,
    pub swaps: usize,
    pub changed: usize,
    pub gaps: Vec<String>,
    pub refused: Vec<(String, String)>,
    pub exhausted: Vec<String>,
    pub degraded: bool,
    pub read_failure: Option<String>,
    pub depth_failure: Option<Error>,
}
pub(super) fn variant(slug: &str) -> Applied<Variant> {
    Ok(match slug {
        "dlmm" => Variant::Dlmm,
        "damm-v2" => Variant::Damm,
        "clmm" => Variant::Clmm,
        "cpmm" => Variant::Cpmm,
        "pumpswap" => Variant::PumpSwap,
        _ => return Err("unsupported variant".into()),
    })
}
pub(super) fn grid(row: &sqlx::postgres::PgRow) -> Applied<(Option<u16>, Option<Scale>)> {
    let step = row
        .try_get::<Option<i32>, _>("step")?
        .map(u16::try_from)
        .transpose()
        .map_err(|_| "invalid step")?;
    let scale = match (
        row.try_get::<Option<i32>, _>("decimals0")?,
        row.try_get::<Option<i32>, _>("decimals1")?,
    ) {
        (Some(a), Some(b)) => Some(Scale {
            decimals: [
                a.try_into().map_err(|_| "invalid decimals")?,
                b.try_into().map_err(|_| "invalid decimals")?,
            ],
            bin_step: step.map(BinStep::Signed),
            by_amounts: false,
        }),
        _ => None,
    };
    Ok((step, scale))
}
struct Followed {
    pool: Pool,
    step: Option<u16>,
}
pub struct Follower {
    chain: i16,
    watched: BTreeMap<String, Followed>,
    pub(super) directory: Directory,
    tail: Tail,
    depth: Refresh,
    cursors: BTreeMap<String, slots::Checkpoint>,
}
impl Follower {
    pub fn new(chain: i16) -> Self {
        Self {
            chain,
            watched: BTreeMap::new(),
            directory: Directory::new(),
            tail: Tail::default(),
            depth: Refresh::default(),
            cursors: BTreeMap::new(),
        }
    }
    /// Hottest first, bounded by the selected tail. Only registered pools
    /// with the token identity required by the event decoder can enter it.
    pub async fn watch(&mut self, db: &mut PgConnection, cap: NonZeroUsize) -> Applied<usize> {
        self.select(db, cap, None).await
    }
    pub(super) async fn select(
        &mut self,
        db: &mut PgConnection,
        cap: NonZeroUsize,
        ids: Option<&[i64]>,
    ) -> Applied<usize> {
        let rows=sqlx::query("SELECT p.pool_id,p.pool_ref::bytea,v.slug,p.bin_step::int AS step,t0.decimals::int AS decimals0,t1.decimals::int AS decimals1,
           t0.address::bytea,count(*) OVER () FROM market.pools p JOIN dex.variants v USING(variant_id)
           JOIN dex.deployments d ON d.deployment_id=p.deployment_id AND d.status<>'retired'
           JOIN asset.tokens t0 ON t0.token_id=p.token0_id JOIN asset.tokens t1 ON t1.token_id=p.token1_id
           WHERE p.chain_no=$1 AND v.slug IN ('dlmm','damm-v2','clmm','cpmm','pumpswap') AND t0.address IS NOT NULL AND ($3::bigint[] IS NULL OR p.pool_id=ANY($3))
           ORDER BY p.pool_id DESC LIMIT $2").bind(self.chain).bind(i64::try_from(cap.get()).map_err(|_|"invalid tail cap")?).bind(ids).fetch_all(db).await?;
        let mut keys = vec![];
        let mut watched = BTreeMap::new();
        let mut directory = Directory::new();
        let mut count = 0;
        for row in rows {
            let pubkey = |i: usize| -> Applied<String> {
                let raw: Vec<u8> = row.try_get(i)?;
                if raw.len() != 32 {
                    return Err("invalid account address".into());
                }
                Ok(base58(&raw))
            };
            let address = pubkey(1)?;
            let variant = variant(&row.try_get::<String, _>(2)?)?;
            let (step, scale) = grid(&row)?;
            count = usize::try_from(row.try_get::<i64, _>(7)?).map_err(|_| "invalid pool count")?;
            let pool = Pool {
                address: address.clone(),
                variant,
                token0: pubkey(6)?,
                fees: None,
            };
            directory.insert(
                address.clone(),
                store::Pool {
                    id: row.try_get(0)?,
                    scale,
                },
            );
            keys.push(address.clone());
            if watched.insert(address, Followed { pool, step }).is_some() {
                return Err("ambiguous Solana pool".into());
            }
        }
        self.depth.retain(&keys.iter().cloned().collect());
        self.cursors.retain(|k, _| watched.contains_key(k));
        self.tail.watch(&keys, cap);
        self.directory = directory;
        self.watched = watched;
        Ok(count.saturating_sub(keys.len()))
    }
    pub(super) async fn poll_accounts(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        limits: &Settings,
        now: impl Fn() -> u64,
        owned: impl Fn() -> bool,
    ) -> Applied<(Poll, Outcome)> {
        if !owned() {
            return Err("lost lease".into());
        }
        let change = self
            .tail
            .poll(limits.degraded_after, limits.reduced, |keys, min| {
                rpc.confirmed(keys, min)
            });
        let mut result = Outcome {
            read_failure: change.failure.clone(),
            degraded: change.degraded,
            ..Default::default()
        };
        self.update(db, rpc, &change, limits, (&now, &owned), &mut result)
            .await?;
        Ok((change, result))
    }
    pub async fn poll(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        limits: &Settings,
        now: impl Fn() -> u64,
        owned: impl Fn() -> bool,
    ) -> Applied<Outcome> {
        let (change, mut result) = self.poll_accounts(db, rpc, limits, now, &owned).await?;
        for (key, slot, account) in change.changed {
            if account.is_none() {
                continue;
            }
            let watched = self.watched.get(&key).ok_or("unexpected pool")?;
            if !owned() {
                return Err("lost lease".into());
            }
            let cursor = match self.cursors.entry(key.clone()) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert(slots::Checkpoint::open(db, self.chain, &key).await?)
                }
            };
            let mut wait = limits.retry_ms.get().min(60000);
            for attempt in 1..=limits.attempts.get() {
                if !owned() {
                    return Err("lost lease".into());
                }
                if let Ok(polled) = scan(
                    &watched.pool,
                    cursor.signature.as_deref(),
                    Some(slot),
                    limits.page,
                    limits.pages,
                    rpc,
                ) {
                    if polled.gap {
                        result.gaps.push(key.clone());
                        break;
                    }
                    if let Some(reason) = &polled.refused {
                        result.refused.push((key.clone(), reason.clone()))
                    }
                    if polled
                        .advance
                        .as_ref()
                        .is_some_and(|s| Some(&s.id) != cursor.signature.as_ref())
                    {
                        if !owned() {
                            return Err("lost lease".into());
                        }
                        result.swaps += cursor
                            .write(db, &self.directory, &polled, watched.step)
                            .await?;
                    }
                    if !polled.pending {
                        break;
                    }
                }
                if attempt == limits.attempts.get() {
                    result.exhausted.push(key.clone());
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                wait = (wait * 2).min(60000);
            }
        }
        crate::store::windows::refresh(db, self.chain).await?;
        Ok(result)
    }
    pub(super) fn token0(&self, key: &str, variant: Variant) -> Option<&str> {
        let pool = &self.watched.get(key)?.pool;
        (pool.variant == variant).then_some(pool.token0.as_str())
    }
    pub(super) fn watched(&self) -> Vec<String> {
        self.watched.keys().cloned().collect()
    }
    pub(super) async fn update(
        &mut self,
        db: &mut PgConnection,
        rpc: &mut impl Reads,
        change: &Poll,
        limits: &Settings,
        clock: (&impl Fn() -> u64, &impl Fn() -> bool),
        result: &mut Outcome,
    ) -> Applied<()> {
        let (now, owned) = clock;
        let mut keys = BTreeSet::new();
        let mut configs = BTreeMap::new();
        let mut vaults = BTreeMap::new();
        let mut invalid = BTreeSet::new();
        for (key, _, account) in &change.changed {
            let Some(a) = account else {
                result
                    .refused
                    .push((key.clone(), "missing-pool-account".into()));
                continue;
            };
            let variant = self.watched.get(key).ok_or("unwatched pool")?.pool.variant;
            if a.owner != variant.program().to_string() || register::mints(a).is_none() {
                result
                    .refused
                    .push((key.clone(), "invalid pool account".into()));
                invalid.insert(key);
                continue;
            }
            let config = match variant {
                Variant::Clmm => clmm::decode_pool(a.view(), &a.owner)?.amm_config,
                Variant::PumpSwap => {
                    let p = invictus_protocols::pump::amm::pool(a.view())?;
                    let pair = [
                        p.pool_base_token_account.to_string(),
                        p.pool_quote_token_account.to_string(),
                    ];
                    keys.extend(pair.iter().cloned());
                    vaults.insert(key, pair);
                    continue;
                }
                Variant::Cpmm => {
                    let p = cpmm::decode_pool(a.view(), &a.owner)?;
                    keys.insert(p.token0_vault.clone());
                    keys.insert(p.token1_vault.clone());
                    vaults.insert(key, [p.token0_vault, p.token1_vault]);
                    p.amm_config
                }
                _ => continue,
            };
            keys.insert(config.clone());
            configs.insert(key, config);
        }
        let mut extra = BTreeMap::new();
        for batch in keys.into_iter().collect::<Vec<_>>().chunks(100) {
            let accounts = rpc
                .confirmed(batch, change.slot)
                .map_err(|_| "auxiliary read failed")?
                .accounts;
            if accounts.len() != batch.len() {
                return Err("auxiliary account count mismatch".into());
            }
            extra.extend(batch.iter().cloned().zip(accounts));
        }
        let mut updates = vec![];
        let mut depth = vec![];
        for (key, slot, account) in &change.changed {
            let Some(a) = account else { continue };
            if invalid.contains(key) {
                continue;
            }
            let watched = self.watched.get_mut(key).ok_or("unwatched pool")?;
            let pool_id = self.directory.get(key).ok_or("missing pool")?.id;
            let config = configs
                .get(key)
                .and_then(|k| extra.get(k))
                .and_then(Option::as_ref);
            let mut decode = || -> Result<State, &'static str> {
                let mut read = PoolRead {
                    pool_id,
                    slot: *slot,
                    observed_ms: now(),
                    account: a,
                    vaults: None,
                    trade_fee_rate: None,
                    creator_fee_rate: None,
                };
                if let Some(names) = vaults.get(key) {
                    let get = |k: &String| {
                        extra
                            .get(k)
                            .and_then(Option::as_ref)
                            .ok_or("vaults-missing")
                    };
                    read.vaults = Some([get(&names[0])?, get(&names[1])?]);
                    if watched.pool.variant == Variant::Cpmm {
                        let c =
                            cpmm::decode_config(config.ok_or("missing config")?.view(), &a.owner)?;
                        read.trade_fee_rate = Some(c.trade_fee_rate);
                        read.creator_fee_rate = Some(c.creator_fee_rate);
                        watched.pool.fees = Some(Fees {
                            protocol_fee_rate: c.protocol_fee_rate.to_string(),
                            fund_fee_rate: c.fund_fee_rate.to_string(),
                        });
                    }
                } else if let Some(c) = config {
                    read.trade_fee_rate = clmm::decode_config(c.view(), &a.owner)
                        .ok()
                        .map(|c| u64::from(c.trade_fee_rate));
                }
                state(read)
            };
            match decode() {
                Ok(row) => updates.push(row),
                Err(reason) => {
                    result.refused.push((key.clone(), reason.into()));
                    continue;
                }
            }
            if matches!(watched.pool.variant, Variant::Clmm | Variant::Dlmm) {
                depth.push(Target {
                    key,
                    pool_id,
                    slot: *slot,
                    account: a,
                });
            }
        }
        if !owned() {
            return Err("lost lease".into());
        }
        slots::states(db, &updates).await?;
        result.changed = updates.len();
        if depth.is_empty() {
            return Ok(());
        }
        let depths = self
            .depth
            .refresh(&depth, now(), limits.depth_ms, limits.max_arrays, rpc)?;
        if !owned() {
            return Err("lost lease".into());
        }
        result.depth_failure = slots::depths(db, &depths).await.err();
        Ok(())
    }
}
