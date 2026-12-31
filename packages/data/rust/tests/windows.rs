use invictus_data::windows::{Sum, Swap, sums};
use invictus_protocols::Int;

#[test]
fn raw_swaps_keep_the_rolling_cut_and_measured_empty_default() {
    let empty = Sum::default();
    let counts: (usize, usize) = (empty.swaps, empty.buys);
    assert_eq!(counts, (0, 0));
    assert_eq!(
        (empty.volume, empty.fees),
        (Some(Int::ZERO), Some(Int::ZERO))
    );
    let trade = |ms, buy| Swap {
        ms,
        buy,
        amount: Some(7.into()),
        input: Some(3.into()),
        fee_ppb: Some(2),
    };
    let [current, previous] = &sums(
        330_000,
        -270_000,
        &[
            trade(30_000, false),
            trade(45_000, true),
            trade(330_000, true),
        ],
    )[0];
    let current = current.as_ref().unwrap();
    assert_eq!((current.swaps, current.buys), (2, 2));
    assert_eq!(current.volume, Some(14.into()));
    assert_eq!(current.fees, Some(12.into()));
    assert_eq!(previous.as_ref().unwrap().swaps, 1);
    assert_eq!(sums(330_000, 30_001, &[])[0], [None, None]);
}
