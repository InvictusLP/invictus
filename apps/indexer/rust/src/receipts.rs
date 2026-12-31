//! Audit differences keyed by (block hash, log index). Only a receipt
//! contradicting a held block can authorize removal.
use crate::{
    batch::Position,
    evm::Log,
    follow::Range,
    fork::{Block, Hash},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Debug)]
pub struct Report {
    pub repair: Vec<usize>,
    pub remove: Vec<usize>,
    pub held: Vec<usize>,
    pub unsettled: usize,
}
type Result<T> = std::result::Result<T, &'static str>;
pub fn in_scope(
    log: &Log,
    contracts: &BTreeSet<alloy_primitives::Address>,
    singletons: &BTreeSet<Hash>,
) -> bool {
    contracts.contains(&log.emitter) || log.topics.get(1).is_some_and(|id| singletons.contains(id))
}
/// O(n log n) for n identities, with a single bounded receipt lookup per
/// distinct disputed transaction. Input slices must already be in scope.
pub fn compare(
    ours: &[Position],
    theirs: &[Position],
    tip: u64,
    bound: u64,
    mut receipt: impl FnMut(Hash) -> Result<Option<Hash>>,
) -> Result<Report> {
    compare_batch(ours, theirs, tip, bound, |txs| {
        txs.iter().copied().map(&mut receipt).collect()
    })
}
pub fn compare_batch(
    ours: &[Position],
    theirs: &[Position],
    tip: u64,
    bound: u64,
    read_many: impl FnOnce(&[Hash]) -> Result<Vec<Option<Hash>>>,
) -> Result<Report> {
    let index = |rows: &[Position]| {
        rows.iter()
            .enumerate()
            .map(|(i, p)| ((p.block_hash, p.index), i))
            .collect::<BTreeMap<_, _>>()
    };
    let (left, right) = (index(ours), index(theirs));
    let mut out = Report::default();
    let mut needed = BTreeSet::new();
    for (key, &i) in &left {
        if !right.contains_key(key) {
            needed.insert(ours[i].tx);
        }
    }
    for (key, &i) in &right {
        if !left.contains_key(key) {
            needed.insert(theirs[i].tx);
        }
    }
    let needed = needed.into_iter().collect::<Vec<_>>();
    let replies = read_many(&needed)?;
    if needed.len() != replies.len() {
        return Err("receipt count mismatch");
    }
    let cache = needed.into_iter().zip(replies).collect::<BTreeMap<_, _>>();
    let read = |p: &Position| cache.get(&p.tx).copied().ok_or("missing receipt");
    for (i, p) in theirs.iter().enumerate() {
        let key = (p.block_hash, p.index);
        if left.contains_key(&key) || right.get(&key) != Some(&i) {
            continue;
        }
        if read(p)? == Some(p.block_hash) {
            out.repair.push(i)
        } else {
            out.unsettled += 1
        }
    }
    for (i, p) in ours.iter().enumerate() {
        let key = (p.block_hash, p.index);
        if right.contains_key(&key) || left.get(&key) != Some(&i) {
            continue;
        }
        if read(p)?.is_some_and(|h| h != p.block_hash) {
            if tip.checked_sub(bound).is_none_or(|last| p.height > last) {
                out.held.push(i)
            } else {
                out.remove.push(i)
            }
        } else {
            out.unsettled += 1
        }
    }
    Ok(out)
}
pub fn verify_repair(
    logs: &[Position],
    range: Range,
    checkpoint: Block,
    mut read: impl FnMut(u64) -> Result<crate::follow::Header>,
) -> Result<BTreeMap<u64, u64>> {
    let mut hashes = BTreeMap::new();
    for log in logs {
        if !(range.from..=range.to.min(checkpoint.height)).contains(&log.height) {
            return Err("repair outside committed range");
        }
        if hashes
            .insert(log.height, log.block_hash)
            .is_some_and(|hash| hash != log.block_hash)
        {
            return Err("repair logs disagree on block hash");
        }
    }
    let mut times = BTreeMap::new();
    if read(checkpoint.height)?.block != checkpoint {
        return Err("checkpoint changed before repair");
    }
    for (height, hash) in hashes {
        let h = read(height)?;
        if h.block != (Block { height, hash }) {
            return Err("repair does not match live header");
        }
        times.insert(height, h.time_ms);
    }
    if read(checkpoint.height)?.block != checkpoint {
        return Err("checkpoint changed during repair");
    }
    Ok(times)
}
#[test]
fn disputes() {
    let p = |height: u64, index| Position {
        height,
        index,
        tx: [height as u8; 32],
        block_hash: [height as u8; 32],
        time_ms: 0,
        tx_index: 0,
    };
    let ours = [p(7, 0), p(7, 1), p(9, 0)];
    let theirs = [p(9, 0), p(2, 1), p(2, 2)];
    let batched = compare_batch(&ours, &theirs, 10, 3, |txs| {
        assert_eq!(txs, &[[2; 32], [7; 32]]);
        Ok(vec![Some([2; 32]), Some([8; 32])])
    })
    .unwrap();
    assert_eq!(batched.repair, [1, 2]);
    assert_eq!(batched.remove, [0, 1]);
    assert!(compare_batch(&ours, &theirs, 10, 3, |_| Ok(vec![])).is_err());
    let mut calls = 0;
    let report = compare(
        &[p(7, 0), p(8, 0), p(4, 0)],
        &[p(2, 0), p(2, 1)],
        10,
        3,
        |tx| {
            calls += 1;
            Ok(match tx[0] {
                2 => Some(tx),
                4 => None,
                _ => Some([0; 32]),
            })
        },
    )
    .unwrap();
    assert_eq!(calls, 4);
    assert_eq!(report.repair, [0, 1]);
    assert_eq!(report.remove, [0]);
    assert_eq!(report.held, [1]);
    assert_eq!(report.unsettled, 1);
}
