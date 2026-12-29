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
