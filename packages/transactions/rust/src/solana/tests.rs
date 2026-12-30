use super::*;

fn limit(units: u32) -> Vec<u8> {
    let mut ix = vec![2];
    ix.extend(units.to_le_bytes());
    ix
}

fn price(micro: u64) -> Vec<u8> {
    let mut ix = vec![3];
    ix.extend(micro.to_le_bytes());
    ix
}

// Legacy message, one signature, a compute budget followed by a DAMM v2 swap.
fn wire(budget: &[Vec<u8>], referral: u8) -> Vec<u8> {
    let mut w = vec![1];
    w.extend([0; 64]);
    w.extend([1, 0, 2, 6]);
    for i in 1..=4 {
        w.extend([i; 32]);
    }
    for program in [DAMM, BUDGET] {
        w.extend(bs58::decode(program).into_vec().unwrap());
    }
    w.extend([7; 32]);
    w.push(1 + budget.len() as u8);
    for ix in budget {
        w.extend([5, 0, ix.len() as u8]);
        w.extend(ix);
    }
    w.extend([4, 14, 3, 3, 1, 2, 3, 3, 1, 2, 0, 3, 3, referral, 3, 4, 24]);
    w.extend(hex::decode("f8c69e91e17587c8").unwrap());
    w.extend(100u64.to_le_bytes());
    w.extend(90u64.to_le_bytes());
    w
}

fn check(wire: &[u8], confirmed_lamports: u64, cap_lamports: u64) -> Review<V> {
    with_referral(wire, confirmed_lamports, cap_lamports, None)
}

#[test]
fn a_favorable_fill_cannot_replace_the_encoded_swap_minimum() {
    let mut w = wire(&[], 4);
    let start = w.len() - 8;
    for n in [0u64, 89] {
        w[start..].copy_from_slice(&n.to_le_bytes());
        assert_eq!(
            check(&w, 5000, 5000),
            Err(ReviewError::Simulation("below-minimum-out"))
        );
    }
}

#[test]
fn liquidity_needs_both_encoded_limits_even_when_simulation_is_favorable() {
    for (kind, encoded, confirmed) in [
        ("add", jzon::array!["11", "10"], jzon::array!["10", "10"]),
        ("add", jzon::array!["10", null], jzon::array!["10", "10"]),
        ("remove", jzon::array!["5", "4"], jzon::array!["5", "5"]),
        ("remove", jzon::array![null, "5"], jzon::array!["0", "5"]),
        ("remove", V::Null, jzon::array!["0", "5"]),
    ] {
        let intent = object! {wallet:"W",kind:kind,bounds:encoded,sides:[{account:"A",mint:"X"},{account:"B",mint:"Y"}]};
        let (a, b) = if kind == "add" {
            ("10", "4")
        } else {
            ("4", "10")
        };
        let pair = |m: &str| object! {before:{owner:"W",mint:m,amount:a},after:{owner:"W",mint:m,amount:b}};
        let result = verify(Act::Liquidity, "", &intent, &confirmed, |_| {
            Ok(object! {slot:"1",failed:false,accounts:{A:pair("X"),B:pair("Y")}})
        });
        assert_eq!(result, Err("outside-bounds"), "{intent}");
    }
}

fn with_referral(
    wire: &[u8],
    confirmed_lamports: u64,
    cap_lamports: u64,
    referral: Option<&str>,
) -> Review<V> {
    let wallet = key(&[1; 32]);
    review(
        Act::Swap,
        wire,
        &HashSet::from([DAMM, BUDGET]),
        &wallet,
        Confirmation {
            bound: &"90".into(),
            amount_in: Some("100"),
            active_bin: None,
            base_lamports: 5000,
            confirmed_lamports,
            cap_lamports,
            referral,
        },
        |_| {
            let mut accounts = V::new_object();
            for (i, mint, start, end) in [(2, "A", "100", "0"), (3, "B", "0", "95")] {
                accounts[&key(&[i; 32])] = object! {before:{mint:mint,owner:wallet.as_str(),amount:start},after:{mint:mint,owner:wallet.as_str(),amount:end}};
            }
            Ok(object! {slot:"1",failed:false,accounts:accounts})
        },
    )
}

#[test]
fn excessive_fee() {
    let w = wire(&[limit(100_000), price(u64::MAX)], 4);
    assert!(matches!(
        check(&w, 5000, 5000),
        Err(ReviewError::AboveCap { .. })
    ));
    let w = wire(&[limit(u32::MAX), price(u64::MAX)], 4);
    assert!(matches!(
        check(&w, 5000, u64::MAX),
        Err(ReviewError::AboveCap { .. })
    ));
}

#[test]
fn fee_includes_base_and_rounds_once_on_the_requested_limit() {
    let w = wire(&[price(11), limit(100_000)], 4);
    assert_eq!(check(&w, 5002, 5002).unwrap()["feeLamports"], "5002");
    assert_eq!(
        check(&w, 5001, 5002),
        Err(ReviewError::FeeChanged { lamports: 5002 })
    );
    assert_eq!(
        check(&w, 5002, 5001),
        Err(ReviewError::AboveCap { lamports: 5002 })
    );
    assert_eq!(
        check(&wire(&[], 4), 5000, 5000).unwrap()["feeLamports"],
        "5000"
    );
    assert_eq!(priority_fee(1_000_000, u32::MAX), 1_400_000);
}

#[test]
fn ambiguous_budgets_refuse_before_simulation() {
    for (budget, error) in [
        (vec![price(1)], ReviewError::MissingLimit),
        (vec![limit(100), limit(200)], ReviewError::DuplicateLimit),
        (vec![price(1), price(0)], ReviewError::DuplicatePrice),
    ] {
        assert_eq!(check(&wire(&budget, 4), 5000, 5000), Err(error));
    }
}

proptest::proptest! {
    #[test]
    fn fee_matches_counting_micro_lamports(price in 0u64..5_000_000, units in 0u32..1_000) {
        let mut total = (0..units).map(|_| u128::from(price)).sum::<u128>();
        let mut lamports = 0;
        while total > 0 {
            lamports += 1;
            total = total.saturating_sub(1_000_000);
        }
        proptest::prop_assert_eq!(priority_fee(price,units),lamports);
    }
}

#[test]
fn unexpected_referral() {
    let w = wire(&[], 3);
    let expected = key(&[4; 32]);
    assert_eq!(check(&w, 5000, 5000), Err(ReviewError::ReferralMismatch));
    assert_eq!(
        with_referral(&w, 5000, 5000, Some(&key(&[3; 32]))),
        Err(ReviewError::ReferralMismatch)
    );
    assert_eq!(
        with_referral(&wire(&[], 4), 5000, 5000, Some(&expected)),
        Err(ReviewError::ReferralMismatch)
    );
    assert_eq!(
        with_referral(&w, 5000, 5000, Some(&expected)).unwrap()["ok"],
        true
    );
}

// Legacy message, one signature: keys 1 to 7, then the listed programs, then the instructions.
fn message(programs: &[&str], instructions: &[(u8, &[u8], Vec<u8>)]) -> Vec<u8> {
    let mut w = vec![1];
    w.extend([0; 64]);
    w.extend([1, 0, 0, 7 + programs.len() as u8]);
    for i in 1..=7 {
        w.extend([i; 32]);
    }
    for program in programs {
        w.extend(bs58::decode(program).into_vec().unwrap());
    }
    w.extend([7; 32]);
    w.push(instructions.len() as u8);
    for (program, accounts, data) in instructions {
        w.extend([*program, accounts.len() as u8]);
        w.extend(*accounts);
        w.push(data.len() as u8);
        w.extend(data);
    }
    w
}

fn swap_data(amount_in: u64) -> Vec<u8> {
    let mut d = hex::decode("f8c69e91e17587c8").unwrap();
    d.extend(amount_in.to_le_bytes());
    d.extend(90u64.to_le_bytes());
    d
}

const SWAP: &[u8] = &[3, 3, 1, 2, 3, 3, 1, 2, 0, 3, 3, 7, 3, 7];

type Ix = (u8, &'static [u8], Vec<u8>);

fn swap_ix(amount_in: u64) -> Ix {
    (7, SWAP, swap_data(amount_in))
}

// The simulation spends `spent` of the input and pays 95. The second value tells whether it ran.
fn review_swap(instructions: &[Ix], amount_in: Option<&str>, spent: i64) -> (Review<V>, bool) {
    let programs = [DAMM, SYSTEM, TOKEN];
    let wallet = key(&[1; 32]);
    let mut simulated = false;
    let result = review(
        Act::Swap,
        &message(&programs, instructions),
        &HashSet::from(programs),
        &wallet,
        Confirmation {
            bound: &"90".into(),
            amount_in,
            active_bin: None,
            base_lamports: 5000,
            confirmed_lamports: 5000,
            cap_lamports: 5000,
            referral: None,
        },
        |_| {
            simulated = true;
            let mut accounts = V::new_object();
            for (i, mint, start, end) in [(2, "A", 1000, 1000 - spent), (3, "B", 0, 95)] {
                accounts[&key(&[i; 32])] = object! {before:{mint:mint,owner:wallet.as_str(),amount:start.to_string()},after:{mint:mint,owner:wallet.as_str(),amount:end.to_string()}};
            }
            Ok(object! {slot:"1",failed:false,accounts:accounts})
        },
    );
    (result, simulated)
}

#[test]
fn a_swap_spends_exactly_the_confirmed_input() {
    let (accepted, _) = review_swap(&[swap_ix(100)], Some("100"), 100);
    assert_eq!(accepted.unwrap()["spent"], "100");
    for (encoded, confirmed) in [
        (1000, Some("100")),
        (101, Some("100")),
        (99, Some("100")),
        (100, Some("0100")),
        (100, None),
    ] {
        assert_eq!(
            review_swap(&[swap_ix(encoded)], confirmed, encoded as i64),
            (Err(ReviewError::AmountInMismatch), false),
            "{encoded} {confirmed:?}"
        );
    }
}

#[test]
fn wrapped_sol_funding_needs_a_sync_after_it() {
    let mut transfer = vec![2, 0, 0, 0];
    transfer.extend(40u64.to_le_bytes());
    let fund: Ix = (8, &[0, 1], transfer);
    let sync: Ix = (9, &[1], vec![17]);
    let swap = swap_ix(100);
    let (accepted, _) = review_swap(&[fund.clone(), sync.clone(), swap.clone()], Some("100"), 60);
    assert_eq!(accepted.unwrap()["swap"]["funded"], "40");
    for (instructions, spent) in [
        (vec![fund.clone(), swap.clone()], 100),
        (vec![sync.clone(), fund.clone(), swap.clone()], 60),
        (vec![fund.clone(), sync, fund, swap], 20),
    ] {
        assert_eq!(
            review_swap(&instructions, Some("100"), spent),
            (Err(ReviewError::UnsyncedFunding), false)
        );
    }
}

fn dlmm_add(active: i32, slippage: i32, active_bin: Option<ActiveBin>) -> Review<V> {
    let mut d = hex::decode("03dd95da6f8d76d5").unwrap();
    d.extend([100u64.to_le_bytes(); 2].concat());
    for n in [active, slippage, -10, 10] {
        d.extend(n.to_le_bytes());
    }
    d.extend([0; 69]);
    let wallet = key(&[1; 32]);
    review(
        Act::Liquidity,
        &message(
            &[DLMM],
            &[(7, &[1, 2, 6, 3, 4, 2, 2, 5, 6, 0, 2, 2, 2, 2, 2], d)],
        ),
        &HashSet::from([DLMM]),
        &wallet,
        Confirmation {
            bound: &jzon::array!["100", "100"],
            amount_in: None,
            active_bin,
            base_lamports: 5000,
            confirmed_lamports: 5000,
            cap_lamports: 5000,
            referral: None,
        },
        |_| {
            let mut accounts = V::new_object();
            for (i, mint) in [(4, 6), (5, 7)] {
                let mint = key(&[mint; 32]);
                accounts[&key(&[i; 32])] = object! {before:{mint:mint.as_str(),owner:wallet.as_str(),amount:"100"},after:{mint:mint.as_str(),owner:wallet.as_str(),amount:"0"}};
            }
            Ok(object! {slot:"1",failed:false,accounts:accounts})
        },
    )
}

#[test]
fn a_dlmm_add_accepts_only_active_bins_inside_the_confirmed_range() {
    let confirmed = |id| {
        Some(ActiveBin {
            id,
            max_slippage: 3,
        })
    };
    for (active, slippage) in [(50, 3), (50, 0), (51, 2), (47, 0)] {
        let result = dlmm_add(active, slippage, confirmed(50));
        assert_eq!(result.unwrap()["ok"], true, "{active} {slippage}");
    }
    for (active, slippage) in [
        (50, 4),
        (50, i32::MAX),
        (50, -1),
        (50, i32::MIN),
        (52, 2),
        (46, 0),
        (i32::MAX, 3),
        (i32::MIN, i32::MAX),
    ] {
        assert_eq!(
            dlmm_add(active, slippage, confirmed(50)),
            Err(ReviewError::ActiveBinOutsideBound),
            "{active} {slippage}"
        );
    }
    assert_eq!(
        dlmm_add(50, 3, None),
        Err(ReviewError::ActiveBinOutsideBound)
    );
}

#[test]
fn an_active_bin_is_confirmed_only_for_a_dlmm_add() {
    let bin = ActiveBin {
        id: 0,
        max_slippage: 3,
    };
    assert_eq!(active_bin(&[], None), Ok(()));
    assert_eq!(
        active_bin(&[], Some(bin)),
        Err(ReviewError::ActiveBinOutsideBound)
    );
}
