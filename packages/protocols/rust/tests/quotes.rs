//! The Solana programs' swaps against the TypeScript package's, which is held to swaps the programs executed.
use invictus_carbon_events::{
    Int, Result,
    meteora::damm,
    raydium::{clmm, cpmm},
};

const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

fn cpmm_curve() -> cpmm::Curve<'static> {
    cpmm::Curve {
        status: 0,
        open_time: 10,
        programs: [TOKEN_PROGRAM; 2],
        reserves: [Int::from(1_000_000), Int::from(1_000_000)],
        trade_fee_rate: 2_500,
        creator_fee_rate: 0,
        creator_fee_on: 0,
    }
}

fn damm_curve() -> damm::Curve {
    damm::Curve {
        liquidity: Int::from(1) << 90_usize,
        sqrt_price: Int::from(1) << 64_usize,
        sqrt_min_price: Int::from(1),
        sqrt_max_price: Int::from(1) << 100_usize,
        activation_point: 10,
        pool_status: 0,
        token_flags: [0; 2],
        collect_fee_mode: 0,
        fee_version: 0,
        fee_numerator: 2_500_000,
        number_of_period: 0,
        dynamic_fee: false,
    }
}

const TICKS: [(i32, i128); 2] = [(-60, 1_000_000), (60, -1_000_000)];

fn clmm_curve() -> clmm::Curve<'static> {
    clmm::Curve {
        status: 0,
        open_time: 10,
        fee_on: 0,
        has_dynamic_fee: false,
        tick_spacing: 1,
        trade_fee_rate: 400,
        sqrt_price_x64: 1 << 64,
        tick: 0,
        liquidity: 1_000_000,
        ticks: &TICKS,
    }
}

fn eval(v: &[&str]) -> Result<String> {
    fn read<T: std::str::FromStr>(text: &str) -> T {
        text.parse().ok().unwrap()
    }
    let amount: Int = read(v[v.len() - 1]);
    let down = v[v.len() - 2] == "1";
    Ok(match v[0] {
        "cpmm" => {
            let curve = cpmm::Curve {
                reserves: [read(v[1]), read(v[2])],
                trade_fee_rate: read(v[3]),
                creator_fee_rate: read(v[4]),
                creator_fee_on: read(v[5]),
                ..cpmm_curve()
            };
            let quote = cpmm::quote_base_input(&curve, &amount, down, 10)?;
            format!(
                "{},{},{}",
                quote.amount_out, quote.trade_fee, quote.creator_fee
            )
        }
        "damm" => {
            let curve = damm::Curve {
                liquidity: read(v[1]),
                sqrt_price: read(v[2]),
                sqrt_min_price: read(v[3]),
                sqrt_max_price: read(v[4]),
                collect_fee_mode: read(v[5]),
                fee_version: read(v[6]),
                fee_numerator: read(v[7]),
                ..damm_curve()
            };
            let quote = damm::quote_exact_in(&curve, &amount, down, 10)?;
            format!("{},{},{}", quote.amount_out, quote.fee, quote.sqrt_price)
        }
        _ => {
            let ticks: Vec<(i32, i128)> = v[6]
                .split(',')
                .map(|tick| tick.split_once(':').unwrap())
                .map(|(tick, net)| (read(tick), read(net)))
                .collect();
            let curve = clmm::Curve {
                liquidity: read(v[1]),
                sqrt_price_x64: read(v[2]),
                tick: read(v[3]),
                tick_spacing: read(v[4]),
                trade_fee_rate: read(v[5]),
                ticks: &ticks,
                ..clmm_curve()
            };
            let quote = clmm::quote_exact_input(&curve, &amount, down, 11)?;
            format!(
                "{},{},{},{},{},{}",
                quote.amount_in,
                quote.amount_out,
                quote.fee,
                quote.sqrt_price_x64,
                quote.tick,
                quote.liquidity
            )
        }
    })
}

#[test]
fn typescript() {
    for line in include_str!("fixtures/quotes.txt").lines() {
        let (args, expected) = line.rsplit_once('|').unwrap();
        let v: Vec<_> = args.split('|').collect();
        assert_eq!(eval(&v).unwrap_or_else(String::from), expected, "{line}");
    }
}

#[test]
fn what_is_not_modelled_is_refused() {
    let amount = Int::from(1_000);
    let cpmm = |curve: cpmm::Curve<'_>| {
        cpmm::quote_base_input(&curve, &amount, true, 10)
            .map(|_| ())
            .unwrap_err()
    };
    let token_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
    let base = cpmm_curve;
    assert_eq!(
        cpmm(cpmm::Curve {
            status: 4,
            ..base()
        }),
        "inactive"
    );
    assert_eq!(
        cpmm(cpmm::Curve {
            open_time: 11,
            ..base()
        }),
        "inactive"
    );
    let programs = [TOKEN_PROGRAM, token_2022];
    assert_eq!(cpmm(cpmm::Curve { programs, ..base() }), "unsupported");
    let reserves = [Int::from(-1), Int::from(1)];
    assert_eq!(
        cpmm(cpmm::Curve { reserves, ..base() }),
        "insufficient-vault"
    );

    let damm = |curve: damm::Curve| {
        damm::quote_exact_in(&curve, &amount, true, 10)
            .map(|_| ())
            .unwrap_err()
    };
    let base = damm_curve;
    assert!(damm::quote_exact_in(&base(), &amount, true, 10).is_ok());
    assert_eq!(
        damm(damm::Curve {
            pool_status: 1,
            ..base()
        }),
        "inactive"
    );
    assert_eq!(
        damm(damm::Curve {
            activation_point: 11,
            ..base()
        }),
        "inactive"
    );
    assert_eq!(
        damm(damm::Curve {
            fee_version: 2,
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        damm(damm::Curve {
            collect_fee_mode: 2,
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        damm(damm::Curve {
            token_flags: [0, 1],
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        damm(damm::Curve {
            number_of_period: 1,
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        damm(damm::Curve {
            dynamic_fee: true,
            ..base()
        }),
        "unsupported"
    );
    let liquidity = Int::ZERO;
    assert_eq!(
        damm(damm::Curve {
            liquidity,
            ..base()
        }),
        "insufficient-liquidity"
    );

    let clmm = |curve: clmm::Curve<'_>| {
        clmm::quote_exact_input(&curve, &amount, true, 11)
            .map(|_| ())
            .unwrap_err()
    };
    let base = clmm_curve;
    assert!(clmm::quote_exact_input(&base(), &amount, true, 11).is_ok());
    assert_eq!(
        clmm(clmm::Curve {
            status: 0x10,
            ..base()
        }),
        "inactive"
    );
    assert_eq!(
        clmm(clmm::Curve {
            open_time: 11,
            ..base()
        }),
        "inactive"
    );
    assert_eq!(
        clmm(clmm::Curve {
            fee_on: 1,
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        clmm(clmm::Curve {
            has_dynamic_fee: true,
            ..base()
        }),
        "unsupported"
    );
    assert_eq!(
        clmm(clmm::Curve {
            tick_spacing: 0,
            ..base()
        }),
        "unsupported"
    );
    // Nothing is initialised where the price goes, and past the 512 arrays the pool's bitmap marks.
    assert_eq!(
        clmm(clmm::Curve {
            ticks: &[],
            ..base()
        }),
        "unsupported"
    );
    let far = [(-60 * 513, 1_000_000), (60, -1_000_000)];
    assert_eq!(
        clmm(clmm::Curve {
            ticks: &far,
            ..base()
        }),
        "unsupported"
    );
}
