//! The same nine observations as tests/invariants.ts. I3-I6 take plain snapshots
//! so the store and publisher tests can also use them.
use std::collections::{BTreeMap, BTreeSet};
pub type Row = (u32, u32);
pub type Rows = BTreeMap<(usize, usize), Row>;
pub type Grant = (usize, u64, u64);
pub fn movement(from: usize, to: usize, rollback: bool, bound: usize) -> bool {
    if rollback {
        from.saturating_sub(to) <= bound
    } else {
        to > from
    }
}
pub fn differing(actual: &Rows, expected: &Rows) -> usize {
    actual
        .keys()
        .chain(expected.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|k| actual.get(k) != expected.get(k))
        .count()
}
pub fn idempotent<T: Eq>(mut apply_and_snapshot: impl FnMut() -> T) -> bool {
    apply_and_snapshot() == apply_and_snapshot()
}
pub fn replay<T: Eq>(state: T, rows: &Rows, apply: impl Fn(&Rows) -> T) -> bool {
    state == apply(rows)
}
pub fn revisions(redis: &BTreeMap<&str, u128>, db: &BTreeMap<&str, u128>, published: bool) -> bool {
    redis.iter().all(|(k, v)| {
        db.get(k)
            .is_some_and(|d| if published { v == d } else { v <= d })
    })
}
pub fn provisional(stored: &[&str], pending: &[(u64, bool)], head: u64) -> bool {
    stored.is_empty()
        && pending
            .iter()
            .all(|&(block, resolved)| resolved || head.saturating_sub(block) < 2)
}
pub fn valid(answers: &[u64], invalid: &BTreeSet<u64>) -> bool {
    answers.iter().all(|a| !invalid.contains(a))
}
pub fn exclusive(grants: &[Grant], flushes: &[(usize, u64)]) -> bool {
    grants.iter().enumerate().all(|(i, &(h, a, b))| {
        grants[i + 1..]
            .iter()
            .all(|&(g, x, y)| g == h || a >= y || x >= b)
            && flushes.iter().all(|&(g, t)| g == h || t < a || t > b)
    })
}
pub fn capacity(sizes: &[(usize, usize)]) -> bool {
    sizes.iter().all(|(size, cap)| size <= cap)
}
#[test]
fn controls() {
    assert!(movement(6, 3, true, 4) && movement(5, 6, false, 4));
    assert!(!movement(6, 5, false, 4) && !movement(9, 4, true, 4));
    let rows = Rows::from([((1, 0), (0, 5))]);
    assert_eq!(differing(&rows, &rows), 0);
    assert_eq!(differing(&rows, &Rows::new()), 1);
    let mut values = BTreeSet::new();
    assert!(idempotent(|| {
        values.insert(1);
        values.clone()
    }));
    let mut n = 0;
    assert!(!idempotent(|| {
        n += 1;
        n
    }));
    let sum = |rows: &Rows| rows.values().map(|x| x.1).sum::<u32>();
    assert!(replay(5, &rows, sum) && !replay(4, &rows, sum));
    let rev = |n| BTreeMap::from([("a", n)]);
    assert!(revisions(&rev(2), &rev(3), false) && revisions(&rev(3), &rev(3), true));
    assert!(
        !revisions(&rev(4), &rev(3), false)
            && !revisions(&rev(2), &rev(3), true)
            && !revisions(&rev(1), &BTreeMap::new(), false)
    );
    assert!(provisional(&[], &[(5, false)], 6) && provisional(&[], &[(5, true)], 9));
    assert!(!provisional(&["p"], &[], 0) && !provisional(&[], &[(5, false)], 7));
    assert!(!valid(&[2], &BTreeSet::from([2])));
    assert!(!exclusive(&[(0, 0, 10), (1, 9, 20)], &[]));
    assert!(!exclusive(&[(0, 0, 10)], &[(1, 5)]));
    assert!(exclusive(&[(0, 0, 10)], &[(0, 11)]));
    assert!(!capacity(&[(2, 1)]));
}
