use invictus_carbon_events::{Int, Result, bin, product::*, tick::*};
fn eval(v: &[&str]) -> Result<String> {
    let a: Int = v[1].parse().unwrap();
    let x = 100000000.into();
    let y = 300000000.into();
    let down = v.get(2) == Some(&"true");
    let p = Pool {
        stable: down,
        reserve_in: x,
        reserve_out: y,
        decimals_in: 6,
        decimals_out: 6,
        token_in_is_token0: true,
    };
    Ok(match v[0] {
        "ray" => {
            invictus_carbon_events::raydium::clmm::sqrt_price_at_tick(v[1].parse().unwrap())?.into()
        }
        "dlmm" => invictus_carbon_events::meteora::dlmm::bin_price(
            v[1].parse().unwrap(),
            v[2].parse().unwrap(),
        )?
        .ok_or("undefined")?
        .into(),
        "tick" => tick_to_sqrt_price(v[1].parse().unwrap())?,
        "bin" => bin::bin_price_x128(
            (v[1].parse::<i32>().unwrap() + 8388608) as u32,
            v[2].parse().unwrap(),
        )?,
        "amountIn" => amount_in(a, p.reserve_in, p.reserve_out, 3000000)?,
        "amountOut" => amount_out(a, p.reserve_in, p.reserve_out, 3000000)?,
        "solidly" => p.solidly_amount_out(a, 3)?,
        "ramses" => p.ramses_amount_out(a, 300)?,
        "next" => next_sqrt_price(
            &tick_to_sqrt_price(0)?,
            12345,
            &a.magnitude().clone().into(),
            down,
            a > Int::ZERO,
        )?,
        "quote" => {
            let q = quote_swap(
                State {
                    sqrt_price: tick_to_sqrt_price(0)?,
                    tick: 0,
                    liquidity: 10000000,
                },
                &[(-60, 2000), (60, 2000)],
                3000,
                down,
                a,
                tick_to_sqrt_price(if down { -120 } else { 120 })?,
            )?;
            return Ok(format!(
                "{},{},{},{},{}",
                q.amount_in, q.amount_out, q.state.sqrt_price, q.state.tick, q.state.liquidity
            ));
        }
        _ => panic!(),
    }
    .to_string())
}
#[test]
fn typescript() {
    for line in include_str!("fixtures/math.txt").lines() {
        let (args, expected) = line.rsplit_once('|').unwrap();
        let v: Vec<_> = args.split('|').collect();

        assert_eq!(eval(&v).unwrap_or_else(String::from), expected, "{line}");
    }
}
#[test]
fn product_oracle() {
    // Enumerate every possible output, testing the fee-adjusted invariant directly.
    for x in 1..16 {
        for y in 1..16 {
            for a in 1..16 {
                for f in [0, 3000000, 999999999] {
                    let oracle = (0..y)
                        .rev()
                        .find(|b| {
                            (Int::from(x + a) * 1000000000u32 - Int::from(a) * f) * (y - b)
                                >= Int::from(x * y) * 1000000000u32
                        })
                        .unwrap();
                    assert_eq!(
                        amount_out(a.into(), x.into(), y.into(), f).unwrap(),
                        Int::from(oracle)
                    );
                }
            }
        }
    }
}
#[test]
fn tick_rounding() {
    for t in (MIN_TICK..MAX_TICK).step_by(7937) {
        let a = tick_to_sqrt_price(t).unwrap();
        let b = tick_to_sqrt_price(t + 1).unwrap();
        assert_eq!(sqrt_price_to_tick(&(&b - 1)).unwrap(), t);
        for l in [1, 1000, u128::MAX] {
            for (zero, den) in [(true, &a * &b), (false, Int::from(1) << 96usize)] {
                let n = ((&b - &a) * l) << if zero { 96usize } else { 0 };
                for up in [false, true] {
                    let value = if zero {
                        amount0_delta(&a, &b, l, up)
                    } else {
                        amount1_delta(&a, &b, l, up)
                    }
                    .unwrap();
                    let error = value * &den - &n;
                    assert!(
                        error.magnitude() < den.magnitude()
                            && (error == Int::ZERO || (error > Int::ZERO) == up)
                    );
                }
            }
        }
    }
}
