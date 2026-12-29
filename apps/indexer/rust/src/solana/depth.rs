//! Depth account inputs are program-derived addresses. The account adapter
//! resolves these seeds and reads up to 100 accounts at a time.
use super::Account;
use invictus_carbon_events::{
    Variant,
    meteora::dlmm,
    raydium::clmm,
    solana::from_base58,
    tick::{MAX_TICK, MIN_TICK},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    num::{NonZeroU64, NonZeroUsize},
};
pub struct Target<'a> {
    pub key: &'a str,
    pub pool_id: i64,
    pub slot: u64,
    pub account: &'a Account,
}
pub struct Seed {
    pub prefix: &'static [u8],
    pub pool: [u8; 32],
    pub index: Vec<u8>,
}
pub trait Arrays {
    fn read(&mut self, program: &str, seeds: &[Seed])
    -> Result<Vec<Option<Account>>, &'static str>;
}
pub struct Depth(pub(crate) Value);
impl Depth {
    pub fn row(&self) -> &Value {
        &self.0
    }
}
#[derive(Default)]
pub struct Refresh {
    last: BTreeMap<String, u64>,
}
impl Refresh {
    pub fn refresh(
        &mut self,
        targets: &[Target<'_>],
        now: u64,
        interval: NonZeroU64,
        max: NonZeroUsize,
        rpc: &mut impl Arrays,
    ) -> Result<Vec<Depth>, &'static str> {
        let mut rows = vec![];
        for t in targets {
            if self
                .last
                .get(t.key)
                .is_some_and(|&at| now.saturating_sub(at) < interval.get())
            {
                continue;
            }
            let program = &t.account.owner;
            let bins = program == &Variant::Dlmm.program().to_string();
            if !bins && program != &Variant::Clmm.program().to_string() {
                return Err("unsupported depth program");
            }
            let mut active = None;
            let (points, reason) = match build(t, bins, &mut active, max.get(), rpc) {
                Ok(points) => (points, None),
                Err(reason) => (vec![], Some(reason)),
            };
            let grid = if bins { "bins" } else { "ticks" };
            let state = if reason.is_some() {
                "unavailable"
            } else {
                "exact"
            };
            rows.push(Depth(json!({"pool_id":t.pool_id,"grid":grid,"active_id":active,"block_number":t.slot,
                "revision":(u128::from(t.slot)<<32).to_string(),"points":points,"state":state,"reason":reason})));
            self.last.insert(t.key.to_owned(), now);
        }
        Ok(rows)
    }
    pub fn retain(&mut self, watched: &std::collections::BTreeSet<String>) {
        self.last.retain(|key, _| watched.contains(key))
    }
}
fn build(
    t: &Target<'_>,
    bins: bool,
    active: &mut Option<i32>,
    max: usize,
    rpc: &mut impl Arrays,
) -> Result<Vec<Value>, &'static str> {
    let pool = from_base58(t.key)
        .and_then(|b| b.try_into().ok())
        .ok_or("invalid pool key")?;
    let a = t.account.view();
    let program = a.owner;
    let mut extension = |prefix| -> Result<Option<Account>, &'static str> {
        let mut answers = rpc.read(
            program,
            &[Seed {
                prefix,
                pool,
                index: vec![],
            }],
        )?;
        if answers.len() != 1 {
            return Err("extension-missing");
        }
        answers.pop().ok_or("extension-missing")
    };
    let (indexes, spacing) = if bins {
        let p = dlmm::decode_pool(a, program)?;
        *active = Some(p.active_id);
        let ext = extension(b"bitmap")?;
        (
            dlmm::bin_array_indexes(&p, t.key, ext.as_ref().map(Account::view), program)?,
            None,
        )
    } else {
        let p = clmm::decode_pool(a, program)?;
        let ext = extension(b"pool_tick_array_bitmap_extension")?.ok_or("extension-missing")?;
        let starts = clmm::tick_array_starts(&p, t.key, ext.view(), program)?
            .into_iter()
            .map(|n| i32::try_from(n).map_err(|_| "array-mismatch"))
            .collect::<Result<Vec<_>, _>>()?;
        (starts, Some(p.tick_spacing))
    };
    if indexes.len() > max {
        return Err("too-many-arrays");
    }
    let mut points = vec![];
    let mut size = 8;
    let mut previous = None;
    let mut push = |at: i64, point: Value, bytes: usize| -> Result<(), &'static str> {
        size += bytes;
        if previous.is_some_and(|n| n >= at) || size > 262144 {
            return Err("too-many-points");
        }
        previous = Some(at);
        points.push(point);
        Ok(())
    };
    for batch in indexes.chunks(100) {
        let seeds = batch
            .iter()
            .map(|&n| {
                if bins {
                    Seed {
                        pool,
                        prefix: b"bin_array",
                        index: i64::from(n).to_le_bytes().to_vec(),
                    }
                } else {
                    Seed {
                        pool,
                        prefix: b"tick_array",
                        index: n.to_be_bytes().to_vec(),
                    }
                }
            })
            .collect::<Vec<_>>();
        let accounts = rpc.read(program, &seeds)?;
        if accounts.len() != batch.len() {
            return Err("array-missing");
        }
        for (&n, account) in batch.iter().zip(accounts) {
            let account = account.ok_or("array-missing")?;
            if let Some(spacing) = spacing {
                let array = clmm::decode_tick_array(account.view(), program, spacing)?;
                if array.pool != t.key || array.start_tick_index != n {
                    return Err("array-mismatch");
                }
                for tick in array.ticks {
                    if tick.has_limit_orders {
                        return Err("limit-orders");
                    }
                    if tick.liquidity_net == 0 {
                        return Err("zero-net-tick");
                    }
                    if tick.liquidity_net == i128::MIN
                        || !(MIN_TICK..=MAX_TICK).contains(&tick.tick)
                    {
                        return Err("too-many-points");
                    }
                    let net = tick.liquidity_net.to_string();
                    push(
                        i64::from(tick.tick),
                        json!({"tick":tick.tick,"net":net}),
                        46 + net.len(),
                    )?;
                }
            } else {
                let array = dlmm::decode_bin_array(account.view(), program)?;
                if array.lb_pair != t.key || array.index != i64::from(n) {
                    return Err("array-mismatch");
                }
                for (i, bin) in array.bins.into_iter().enumerate() {
                    if bin.open_order_amount > 0 || bin.processed_order_remaining > 0 {
                        return Err("limit-orders");
                    }
                    if bin.amount_x == 0 && bin.amount_y == 0 {
                        continue;
                    }
                    let at = i64::from(n) * 70 + i as i64;
                    if !(-2000000..=2000000).contains(&at) {
                        return Err("too-many-points");
                    }
                    let (x, y) = (bin.amount_x.to_string(), bin.amount_y.to_string());
                    push(at, json!({"bin":at,"x":x,"y":y}), 38 + x.len() + y.len())?;
                }
            }
        }
    }
    if serde_json::to_vec(&points)
        .map_err(|_| "invalid depth")?
        .len()
        > 196608
    {
        return Err("too-many-points");
    }
    Ok(points)
}

/// A Solana program address is the first off-curve digest in descending bump order.
#[cfg(feature = "live-store")]
pub fn program_address(program: &str, seed: &Seed) -> Result<(String, u8), &'static str> {
    use curve25519_dalek::edwards::CompressedEdwardsY;
    use sha2::{Digest, Sha256};
    use solana_pubkey::Pubkey;
    let program: Pubkey = program.parse().map_err(|_| "invalid program")?;
    if seed.prefix.len() > 32 || seed.index.len() > 32 {
        return Err("invalid seed");
    }
    let base = Sha256::new()
        .chain_update(seed.prefix)
        .chain_update(seed.pool)
        .chain_update(&seed.index);
    for bump in (0..=u8::MAX).rev() {
        let key: [u8; 32] = base
            .clone()
            .chain_update([bump])
            .chain_update(program.as_ref())
            .chain_update(b"ProgramDerivedAddress")
            .finalize()
            .into();
        if CompressedEdwardsY(key).decompress().is_none() {
            return Ok((Pubkey::from(key).to_string(), bump));
        }
    }
    Err("no program address")
}

#[cfg(all(test, feature = "live-store"))]
#[test]
fn matches_solana_kit_addresses() -> Result<(), Box<dyn std::error::Error>> {
    let mut bumps = std::collections::BTreeSet::new();
    for line in include_str!("../../tests/fixtures/addresses.txt").lines() {
        let (program, prefix, n, index, key, bump): (&str, &str, u8, Vec<u8>, String, u8) =
            serde_json::from_str(line)?;
        let seed = Seed {
            prefix: prefix.as_bytes(),
            pool: [n; 32],
            index,
        };
        assert_eq!(program_address(program, &seed)?, (key, bump));
        bumps.insert(bump);
    }
    assert!(bumps.contains(&255) && bumps.len() >= 3);
    Ok(())
}
