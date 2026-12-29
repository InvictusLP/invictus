use invictus_transactions::cash::{Cash, Leg, Micro, Refusal, Rules, plan};

const USD: Micro = 1_000_000;

fn rules() -> Rules {
    Rules {
        margin_bps: 50,
        min_cross: USD,
        max_crossings: 3,
        gas_top_up: 2 * USD,
    }
}
fn cash(chain: &str, dollars: u128, has_gas: bool) -> Cash {
    let decimals = if chain == "bsc" { 18 } else { 6 };
    Cash {
        chain: chain.into(),
        units: dollars * 10u128.pow(decimals.into()),
        decimals,
        has_gas,
    }
}
fn cross(from: &str, to: &str, micro: Micro) -> Leg {
    Leg::Cross {
        from: from.into(),
        to: to.into(),
        micro,
    }
}
fn add(chain: &str, micro: Micro) -> Leg {
    Leg::Add {
        chain: chain.into(),
        micro,
    }
}

#[test]
fn dollars_on_the_pools_chain_pay_first_and_cross_nothing() {
    let held = [cash("base", 100, true), cash("solana", 900, true)];
    assert_eq!(
        plan(100 * USD, "base", &held, 5 * USD, &rules()),
        Ok(vec![add("base", 100 * USD)])
    );
}

#[test]
fn one_crossing_brings_the_shortfall_and_its_cost_from_the_smallest_balance_that_covers_it() {
    let held = [
        cash("solana", 40, true),
        cash("base", 900, true),
        cash("bsc", 80, true),
    ];
    assert_eq!(
        plan(100 * USD, "solana", &held, 5 * USD, &rules()),
        Ok(vec![
            cross("bsc", "solana", 60_300_000),
            add("solana", 100 * USD)
        ])
    );
}

#[test]
fn a_chain_without_gas_gets_it_from_the_gas_money_before_anything_else() {
    let held = [cash("base", 100, true)];
    let legs = plan(50 * USD, "hyperevm", &held, 5 * USD, &rules()).unwrap();
    assert_eq!(
        legs,
        [
            Leg::BuyGas {
                from: "base".into(),
                to: "hyperevm".into(),
                micro: 2 * USD
            },
            cross("base", "hyperevm", 50_250_000),
            add("hyperevm", 50 * USD),
        ]
    );
    assert_eq!(
        plan(50 * USD, "hyperevm", &held, USD, &rules()),
        Err(Refusal::GasReserveLow)
    );
}

#[test]
fn the_gas_money_is_never_spent_on_a_deposit() {
    let held = [cash("base", 100, true)];
    let ask = |need| plan(need, "base", &held, 5 * USD, &rules());
    assert!(ask(95 * USD).is_ok());
    assert_eq!(ask(95 * USD + 1), Err(Refusal::Short));
}

#[test]
fn a_refusal_names_the_chains_whose_dollars_cannot_move() {
    let held = [cash("base", 10, true), cash("bsc", 500, false)];
    assert_eq!(
        plan(100 * USD, "base", &held, 0, &rules()),
        Err(Refusal::GasMissing(vec!["bsc".into()]))
    );
    let nowhere = [cash("base", 100, false)];
    assert_eq!(
        plan(10 * USD, "base", &nowhere, 5 * USD, &rules()),
        Err(Refusal::GasMissing(vec!["base".into()]))
    );
}

#[test]
fn nonsense_and_dust_are_refused() {
    let twice = [cash("base", 10, true), cash("base", 10, true)];
    assert_eq!(
        plan(USD, "base", &twice, 0, &rules()),
        Err(Refusal::Invalid)
    );
    assert_eq!(plan(0, "base", &[], 0, &rules()), Err(Refusal::Invalid));
    let mut dust = cash("bsc", 0, true);
    dust.units = 999_999_999_999; // less than a micro-dollar at 18 decimals
    assert_eq!(plan(1, "bsc", &[dust], 0, &rules()), Err(Refusal::Short));
    let mut huge = cash("base", 0, true);
    huge.units = u128::MAX;
    assert_eq!(
        plan(
            u128::MAX,
            "solana",
            &[cash("solana", 0, true), huge],
            0,
            &rules()
        ),
        Err(Refusal::Invalid)
    );
}

/// Every small balance sheet against a search over all subsets of sources.
#[test]
fn plans_conserve_money_and_use_the_fewest_crossings() {
    let names = ["base", "bsc", "ethereum", "arc"];
    let amounts = [0u128, 3, 20, 55];
    for code in 0..amounts.len().pow(4) {
        let mut held = vec![cash("solana", 7, true)];
        for (i, name) in names.iter().enumerate() {
            held.push(cash(
                name,
                amounts[code / amounts.len().pow(i as u32) % 4],
                true,
            ));
        }
        for need in [5u128, 8, 26, 70, 130] {
            let (need, reserve, rules) = (need * USD, 5 * USD, rules());
            let total: Micro = held[1..]
                .iter()
                .map(|c| c.units / 10u128.pow(u32::from(c.decimals) - 6))
                .sum::<Micro>()
                + 7 * USD;
            let missing = need.saturating_sub(7 * USD);
            let fewest = (0u32..16)
                .filter(|set| {
                    let lands: Micro = (0..4)
                        .filter(|i| set >> i & 1 == 1)
                        .map(|i| {
                            let c = &held[i + 1];
                            c.units / 10u128.pow(u32::from(c.decimals) - 6) * 10_000 / 10_050
                        })
                        .sum();
                    lands >= missing
                })
                .map(u32::count_ones)
                .min();
            match plan(need, "solana", &held, reserve, &rules) {
                Ok(legs) => {
                    let out: Micro = legs
                        .iter()
                        .filter_map(|l| match l {
                            Leg::Cross { micro, .. } => Some(*micro),
                            _ => None,
                        })
                        .sum();
                    let lands: Micro = out * 10_000 / 10_050;
                    assert!(lands + 3 >= missing, "{held:?} {need}");
                    assert!(total - out - need.min(7 * USD) >= reserve);
                    assert_eq!(Some(legs.len() as u32 - 1), fewest, "{held:?} {need}");
                }
                Err(Refusal::Scattered) => assert_eq!(fewest, Some(4)),
                Err(refusal) => {
                    assert_eq!(refusal, Refusal::Short);
                    // Refused only when the money, its margin and the gas money do not fit.
                    assert!(total < need + missing / 200 + 5 + reserve || fewest.is_none());
                }
            }
        }
    }
}
