use invictus_data::price::{Amount, NO_ROUTE, Pool, Price, Rules, decimal, prices};
use invictus_protocols::{Int, Ratio, tick::sqrt_price_to_price};
use std::collections::{BTreeMap, HashMap};

const NOW: i64 = 1_000;
// X is the token priced, S the stable anchor, M and N lie between.
const X: i64 = 1;
const M: i64 = 2;
const N: i64 = 3;
const S: i64 = 9;

fn rules() -> Rules {
    Rules {
        min_weight_usd: 1_000,
        outlier_bps: 1_000,
        peg_bps: 100,
        max_routes: 512,
        max_age_s: 60,
    }
}
fn ratio(n: u64, d: u64) -> Ratio {
    Ratio::scaled(n.into(), d.into(), 0, 0).unwrap()
}
/// `token` worth `per` of `other`, whose reserve is `held` whole units.
fn pool(id: i64, token: i64, other: i64, per: Ratio, held: u64) -> Pool {
    let six = |n: u64| Amount {
        units: Int::from(n) * 1_000_000,
        decimals: 6,
    };
    Pool {
        id,
        tokens: [token, other],
        price: per,
        reserves: [six(1), six(held)],
        observed_at: NOW,
    }
}
fn run_at(pools: &[Pool], stable: Ratio) -> BTreeMap<i64, Price> {
    prices(pools, &HashMap::from([(S, stable)]), &rules(), NOW).unwrap()
}
fn run(pools: &[Pool]) -> Price {
    run_at(pools, ratio(1, 1))[&X].clone()
}
fn exact(n: u64, d: u64) -> Price {
    Price::Exact {
        usd: ratio(n, d),
        observed_at: NOW,
    }
}

#[test]
fn one_and_two_hops_reach_the_anchor_from_either_side_of_the_pool() {
    assert_eq!(run(&[pool(1, X, S, ratio(2, 1), 100_000)]), exact(2, 1));
    let mut flipped = pool(1, S, X, ratio(1, 2), 1);
    flipped.reserves.reverse();
    flipped.reserves[0].units = Int::from(100_000_000_000u64);
    assert_eq!(run(&[flipped]), exact(2, 1));
    let hops = [
        pool(1, X, M, ratio(2, 1), 100_000),
        pool(2, M, S, ratio(3, 1), 100_000),
    ];
    assert_eq!(run(&hops), exact(6, 1));
}

#[test]
fn a_token_out_of_reach_is_unavailable_and_never_zero() {
    assert_eq!(
        run(&[pool(1, X, N, ratio(2, 1), 1_000_000)]),
        Price::Unavailable(NO_ROUTE)
    );
    let three = [
        pool(1, X, M, ratio(2, 1), 100_000),
        pool(2, M, N, ratio(3, 1), 100_000),
        pool(3, N, S, ratio(4, 1), 100_000),
    ];
    assert_eq!(run(&three), Price::Unavailable(NO_ROUTE));
    assert_eq!(
        run(&[pool(1, X, S, ratio(2, 1), 499)]),
        Price::Unavailable(NO_ROUTE)
    );
}

#[test]
fn a_deep_pool_beside_a_thin_intermediate_carries_only_the_thin_weight() {
    // X/M claims a fortune in M, while M itself rests on 600 dollars of depth: a planted pair must not set a price.
    let planted = [
        pool(1, X, M, ratio(1_000, 1), 1_000_000_000),
        pool(2, M, S, ratio(1, 1), 600),
        pool(3, X, S, ratio(2, 1), 50_000),
    ];
    assert_eq!(run(&planted), exact(2, 1));
}

#[test]
fn thin_and_outlying_pools_do_not_move_the_price() {
    let base = [
        pool(1, X, S, ratio(2, 1), 100_000),
        pool(2, X, S, ratio(205, 100), 80_000),
        pool(3, X, S, ratio(195, 100), 60_000),
    ];
    let before = run(&base);
    assert_eq!(before, exact(2, 1));
    for per in 1..200 {
        // A thousand thin pools are as harmless as one; a heavier one far off is dropped as an outlier.
        let mut many = base.to_vec();
        many.extend((10..1_010).map(|id| pool(id, X, S, ratio(per * 100, 1), 499)));
        many.push(pool(9_999, X, S, ratio(per * 100, 1), 5_000));
        assert_eq!(run(&many), before);
    }
}

#[test]
fn an_anchor_off_its_peg_disputes_the_price_through_every_hop() {
    let pools = [
        pool(1, X, M, ratio(2, 1), 100_000),
        pool(2, M, S, ratio(3, 1), 100_000),
    ];
    let off = run_at(&pools, ratio(95, 100));
    assert_eq!(
        off[&X],
        Price::Disputed {
            face: ratio(6, 1),
            observed: ratio(57, 10),
            observed_at: NOW
        }
    );
    assert_eq!(run_at(&pools, ratio(995, 1_000))[&X], exact(6, 1));
}

#[test]
fn a_price_is_as_old_as_its_oldest_input() {
    let mut pools = [
        pool(1, X, M, ratio(2, 1), 100_000),
        pool(2, M, S, ratio(3, 1), 100_000),
    ];
    pools[1].observed_at = NOW - 90;
    assert_eq!(
        run(&pools),
        Price::Stale {
            usd: ratio(6, 1),
            observed_at: NOW - 90
        }
    );
}

#[test]
fn a_recorded_pool_state_prices_weth_exactly() {
    let per = sqrt_price_to_price("3876726409386208396353915".parse().unwrap(), 18, 6).unwrap();
    let Price::Exact { usd, .. } = run(&[pool(1, X, S, per, 1_000_000)]) else {
        panic!("not exact")
    };
    let micro = usd.numerator * 1_000_000 / usd.denominator;
    assert_eq!(micro, Int::from(2_394_259_052u64));
}

#[test]
fn stored_text_keeps_small_prices_and_rounds_them_up() {
    assert_eq!(decimal(&ratio(2, 1), 36), "2");
    assert_eq!(decimal(&ratio(1, 10_000), 36), "0.0001");
    assert_eq!(decimal(&ratio(2, 3), 3), "0.667");
    assert_eq!(decimal(&ratio(1, u64::MAX), 3), "0.001");
}

/// Order of the input, and which pool comes first, never changes a price.
#[test]
fn the_order_of_pools_does_not_matter() {
    let mut pools: Vec<Pool> = (1..40)
        .map(|i| {
            let (a, b) = [(X, S), (M, S), (X, M), (N, M), (N, X)][i as usize % 5];
            pool(
                i,
                a,
                b,
                ratio(100 + i as u64 % 7, 100),
                2_000 + 137 * i as u64,
            )
        })
        .collect();
    let expected = run_at(&pools, ratio(1, 1));
    for turn in 1..pools.len() {
        pools.rotate_left(turn);
        assert_eq!(run_at(&pools, ratio(1, 1)), expected);
    }
}
