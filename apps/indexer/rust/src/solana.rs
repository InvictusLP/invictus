//! Bounded account tail and finalized signature scan. RPC adapters pass
//! normalized transactions to the same extractor used by archive replay.
#[cfg(feature = "live-store")]
pub mod apply;
pub mod depth;
#[cfg(feature = "live-store")]
pub mod discovery;
#[cfg(feature = "live-store")]
mod instructions;
#[cfg(feature = "live-store")]
mod reads;
#[cfg(feature = "live-store")]
pub mod register;
mod state;
#[cfg(feature = "live-store")]
pub(crate) mod stream;
use crate::swaps::{Pool, Swap, Transaction, extract};
pub use state::{PoolRead, State, state};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    num::NonZeroUsize,
};

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Account {
    pub owner: String,
    pub lamports: u64,
    pub data: Vec<u8>,
}
pub struct Accounts {
    pub slot: u64,
    pub accounts: Vec<Option<Account>>,
}
pub struct Poll {
    pub changed: Vec<(String, u64, Option<Account>)>,
    pub degraded: bool,
    pub failure: Option<String>,
    pub slot: Option<u64>,
}
#[derive(Default)]
pub struct Tail {
    keys: Vec<String>,
    slot: Option<u64>,
    last: BTreeMap<String, Option<Account>>,
    failures: usize,
}
impl Tail {
    pub fn watch(&mut self, keys: &[String], max: NonZeroUsize) -> usize {
        let mut seen = BTreeSet::new();
        self.keys = keys
            .iter()
            .filter(|s| seen.insert(s.as_str()))
            .take(max.get())
            .cloned()
            .collect();
        let kept: BTreeSet<_> = self.keys.iter().collect();
        self.last.retain(|k, _| kept.contains(k));
        keys.iter().collect::<BTreeSet<_>>().len() - self.keys.len()
    }
    pub fn poll(
        &mut self,
        after: NonZeroUsize,
        reduced: NonZeroUsize,
        mut read: impl FnMut(&[String], Option<u64>) -> Result<Accounts, String>,
    ) -> Poll {
        let mut p = Poll {
            changed: vec![],
            degraded: false,
            failure: None,
            slot: None,
        };
        let limit = if self.failures >= after.get() {
            reduced.get().min(self.keys.len())
        } else {
            self.keys.len()
        };
        for keys in self.keys[..limit].chunks(100) {
            match read(keys, self.slot) {
                Ok(a)
                    if a.accounts.len() == keys.len() && self.slot.is_none_or(|s| a.slot >= s) =>
                {
                    p.slot = Some(p.slot.map_or(a.slot, |s| s.max(a.slot)));
                    for (key, account) in keys.iter().zip(a.accounts) {
                        if self.last.get(key) != Some(&account) {
                            self.last.insert(key.clone(), account.clone());
                            p.changed.push((key.clone(), a.slot, account));
                        }
                    }
                }
                Ok(_) => {
                    p.failure
                        .get_or_insert_with(|| "wrong account count or regressing slot".into());
                }
                Err(e) => {
                    p.failure.get_or_insert(e);
                }
            }
        }
        self.slot = self.slot.max(p.slot);
        self.failures = if p.failure.is_some() {
            self.failures.saturating_add(1)
        } else {
            0
        };
        p.degraded = self.failures >= after.get();
        p
    }
}
#[derive(Clone, Debug)]
pub struct Signature {
    pub id: String,
    pub slot: u64,
    pub failed: bool,
}
pub type BlockInfo = ([u8; 32], Option<u64>);
pub type TxRead = Option<(Transaction, Option<u64>)>;
pub trait Finalized {
    fn signatures(
        &mut self,
        pool: &str,
        before: Option<&str>,
        limit: usize,
        min_slot: Option<u64>,
    ) -> Result<Vec<Signature>, String>;
    fn transaction(
        &mut self,
        pool: &Pool,
        row: &Signature,
    ) -> Result<Option<(Transaction, Option<u64>)>, String>;
    fn transactions(
        &mut self,
        pool: &Pool,
        rows: &[&Signature],
    ) -> Result<VecDeque<TxRead>, String> {
        rows.iter().map(|row| self.transaction(pool, row)).collect()
    }
    fn block(&mut self, slot: u64) -> Result<Option<BlockInfo>, String>;
    fn blocks(&mut self, slots: &[u64]) -> Result<Vec<Option<BlockInfo>>, String> {
        slots.iter().map(|&slot| self.block(slot)).collect()
    }
}
#[derive(Default)]
pub struct Scan {
    pub transaction_indices: BTreeMap<String, i32>,
    pub swaps: Vec<(Swap, [u8; 32], u64)>,
    pub advance: Option<Signature>,
    pub gap: bool,
    pub pending: bool,
    pub refused: Option<String>,
    pub calls: usize,
}
fn signatures(
    address: &str,
    cursor: Option<(&str, bool)>,
    min_slot: Option<u64>,
    page: NonZeroUsize,
    pages: NonZeroUsize,
    reads: &mut impl Finalized,
    result: &mut Scan,
) -> Result<Vec<Signature>, String> {
    let mut seen = BTreeSet::new();
    let mut found: Vec<Signature> = vec![];
    let mut reached = cursor.is_none();
    for _ in 0..if reached { 1 } else { pages.get() } {
        result.calls += 1;
        let rows = reads.signatures(
            address,
            found.last().map(|s| s.id.as_str()),
            page.get(),
            min_slot,
        )?;
        if rows.len() > page.get() {
            return Err("signature page exceeded limit".into());
        }
        let short = rows.len() < page.get();
        for row in rows {
            if !seen.insert(row.id.clone()) || found.last().is_some_and(|s| row.slot > s.slot) {
                result.gap = true;
                return Ok(vec![]);
            }
            if let Some((id, inclusive)) = cursor
                && id == row.id
            {
                if inclusive {
                    found.push(row);
                }
                reached = true;
                break;
            }
            found.push(row);
        }
        if reached || short {
            break;
        }
    }
    if !reached {
        // Only program discovery can resume from a partial history. A pool
        // scan below must prove continuity before it can advance coverage.
        result.gap = true;
        found.truncate(page.get());
    }
    Ok(found)
}
/// Newest first until the cursor is proven, then oldest first. One block
/// read per distinct slot with swaps. O(n log n) for n bounded signatures.
pub fn scan(
    pool: &Pool,
    cursor: Option<&str>,
    min_slot: Option<u64>,
    page: NonZeroUsize,
    pages: NonZeroUsize,
    reads: &mut impl Finalized,
) -> Result<Scan, String> {
    if !pool.valid() {
        return Err("invalid pool".into());
    }
    let mut result = Scan::default();
    let found = signatures(
        &pool.address,
        cursor.map(|s| (s, false)),
        min_slot,
        page,
        pages,
        reads,
        &mut result,
    )?;
    if result.gap {
        return Ok(result);
    }
    // Fetch the bounded page before advancing anything. An RPC error on
    // any successful signature fails this poll, even after a pending one.
    let rows = found.iter().rev().filter(|s| !s.failed).collect::<Vec<_>>();
    result.calls += rows.len();
    let mut fetched = reads.transactions(pool, &rows)?;
    if fetched.len() != rows.len() {
        return Err("wrong transaction count".into());
    }
    let mut blocks = BTreeMap::new();
    for row in found.into_iter().rev() {
        if !row.failed {
            let Some((tx, time)) = fetched.pop_front().ok_or("missing transaction response")?
            else {
                result.pending = true;
                break;
            };
            if tx.slot != row.slot || tx.failed || tx.signature != row.id {
                result.pending = true;
                break;
            }
            let swaps = match extract(pool, &tx) {
                Ok(swaps) => swaps,
                Err(e) => {
                    result.refused = Some(e);
                    break;
                }
            };
            if !swaps.is_empty() {
                if let std::collections::btree_map::Entry::Vacant(entry) = blocks.entry(row.slot) {
                    result.calls += 1;
                    entry.insert(reads.block(row.slot)?);
                }
                let Some((hash, seconds)) =
                    blocks[&row.slot].and_then(|(hash, at)| at.or(time).map(|s| (hash, s)))
                else {
                    result.pending = true;
                    result.refused = Some("the block has no hash or time".into());
                    break;
                };
                let ms = seconds.checked_mul(1000).ok_or("block time overflow")?;
                result
                    .swaps
                    .extend(swaps.into_iter().map(|swap| (swap, hash, ms)));
            }
        }
        result.advance = Some(row);
    }
    Ok(result)
}
#[test]
fn degrade_and_recover() {
    let mut tail = Tail::default();
    let keys: Vec<_> = (0..205).map(|i| i.to_string()).collect();
    assert_eq!(tail.watch(&keys, 201.try_into().unwrap()), 4);
    let after = 2.try_into().unwrap();
    let reduced = 3.try_into().unwrap();
    for expected in [false, true] {
        assert_eq!(
            tail.poll(after, reduced, |_, _| Err("offline".into()))
                .degraded,
            expected
        )
    }
    let mut counts = vec![];
    let mut read = |keys: &[String], _: Option<u64>| {
        counts.push(keys.len());
        Ok(Accounts {
            slot: 1,
            accounts: vec![None; keys.len()],
        })
    };
    assert_eq!(tail.poll(after, reduced, &mut read).changed.len(), 3);
    assert_eq!(tail.poll(after, reduced, &mut read).changed.len(), 198);
    assert_eq!(counts, [3, 100, 100, 1]);
}
