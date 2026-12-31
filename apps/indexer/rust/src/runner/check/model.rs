use super::follow::Range;

pub(super) fn prefer_retry(fresh: usize, keys: usize, soft: usize) -> bool {
    keys >= soft || fresh >= 7
}
pub(super) fn fits(keys: usize, new: usize, hard: usize) -> bool {
    new == 0 || keys.saturating_add(new) <= hard
}
pub(super) fn frontier(frontier: u64, range: Range) -> u64 {
    if range.from <= frontier {
        frontier.max(range.to.saturating_add(1))
    } else {
        frontier
    }
}
#[derive(PartialEq, Debug)]
pub(super) enum Decision {
    Keep,
    Transfer(i64),
    Close,
}
pub(super) fn destination(
    moved: bool,
    at_destination: bool,
    expected: i64,
    receipt: Option<i64>,
    stored: i64,
) -> Decision {
    let required = receipt.unwrap_or(expected).max(expected);
    if !(moved || at_destination) {
        return Decision::Keep;
    }
    if receipt == Some(0) || stored >= required && receipt.is_none_or(|n| n >= expected) {
        Decision::Close
    } else if moved {
        Decision::Transfer(required)
    } else {
        Decision::Keep
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn destination_needs_the_whole_group() {
        use Decision::*;
        assert_eq!(destination(true, false, 1, None, 0), Transfer(1));
        assert_eq!(destination(true, false, 1, Some(2), 1), Transfer(2));
        assert_eq!(destination(false, true, 2, Some(1), 2), Keep);
        assert_eq!(destination(false, true, 2, Some(2), 2), Close);
        assert_eq!(destination(true, false, 2, Some(0), 0), Close);
        assert_eq!(destination(false, false, 1, Some(0), 0), Keep);
        assert_eq!(destination(false, true, 1, None, 0), Keep);
    }
    #[test]
    fn full_page_reserve_and_recovery() {
        assert!(fits(49_999, 50_000, 100_000));
        assert!(prefer_retry(0, 50_000, 50_000));
        assert!(!fits(50_001, 50_000, 100_000));
        assert!(fits(100_000, 0, 100_000));
        assert!(!prefer_retry(0, 49_999, 50_000));
    }
    #[test]
    fn gaps_cannot_be_skipped_by_retry_reordering() {
        for n in 0..256 {
            let gap = Range {
                from: n + 1,
                to: n + 3,
            };
            assert_eq!(frontier(n, gap), n);
            assert_eq!(frontier(n, Range { from: n, to: n }), n + 1);
            assert_eq!(frontier(n + 1, gap), n + 4);
            assert_eq!(frontier(n + 4, gap), n + 4);
        }
    }
}
