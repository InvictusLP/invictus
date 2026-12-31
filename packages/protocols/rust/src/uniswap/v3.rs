use crate::Int;

pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v3-factory.json"));
pub static POOL: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/uniswap/abi/v3-pool.json"));
pub static POSITION_MANAGER: crate::evm::Contract = crate::evm::Contract::new(include_str!(
    "../../../src/uniswap/abi/v3-position-manager.json"
));

/// What one token's fees since the position's last checkpoint come to, in base units: `growth` values are per unit of
/// liquidity in Q128 and wrap at 2^256, as the pool keeps them. `outside` is the growth stored at the two range ends.
pub fn fees(
    liquidity: &Int,
    tick: i32,
    range: [i32; 2],
    global: &Int,
    outside: [&Int; 2],
    last: &Int,
) -> Int {
    let below = match tick >= range[0] {
        true => outside[0].clone(),
        false => global - outside[0],
    };
    let above = match tick < range[1] {
        true => outside[1].clone(),
        false => global - outside[1],
    };
    fees_since(liquidity, &(global - below - above), last)
}

/// The same Q128 fee accounting applies when StateView supplies inside growth directly.
pub fn fees_since(liquidity: &Int, inside: &Int, last: &Int) -> Int {
    let wrap = Int::from(1) << 256;
    let grown = (inside - last) % &wrap;
    let grown = (grown + &wrap) % wrap;
    (liquidity * grown) >> 128
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against a pool that is walked tick by tick, flipping what each range end stores when it is crossed.
    #[test]
    fn fees_are_what_grew_while_the_price_was_in_range() {
        let wrap = Int::from(1) << 256;
        let mut seed = 7u64;
        let mut random = |n: u64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        for _ in 0..200 {
            let low = random(20) as i32 - 10;
            let range = [low, low + 1 + random(10) as i32];
            let liquidity = Int::from(random(1 << 30) + 1) << random(90);
            let mut tick = random(40) as i32 - 20;
            // Near the end of the counter, so that it wraps.
            let mut global: Int = &wrap - Int::from(random(1000));
            // A new tick stores all growth as below it when the price is at or above it.
            let mut outside = range.map(|end| match tick >= end {
                true => global.clone(),
                false => Int::ZERO,
            });
            let inside = |tick| (range[0]..range[1]).contains(&tick);
            let mut last = None;
            let mut earned = Int::ZERO;
            for step in 0..30 {
                let grown = Int::from(random(1 << 40)) << random(90);
                global = (global + &grown) % &wrap;
                if step == 10 {
                    // The checkpoint is the growth inside then, which one unit of Q128 liquidity reads from zero.
                    let one = Int::from(1) << 128;
                    let ends = [&outside[0], &outside[1]];
                    last = Some(fees(&one, tick, range, &global, ends, &Int::ZERO));
                } else if last.is_some() && inside(tick) {
                    earned += grown;
                }
                let to = random(40) as i32 - 20;
                while tick != to {
                    let crossed = tick.max(tick + (to - tick).signum());
                    for (end, stored) in range.iter().zip(&mut outside) {
                        if *end == crossed {
                            *stored = (&global - &*stored + &wrap) % &wrap;
                        }
                    }
                    tick += (to - tick).signum();
                }
            }
            let ends = [&outside[0], &outside[1]];
            assert_eq!(
                fees(&liquidity, tick, range, &global, ends, &last.unwrap()),
                (&liquidity * earned) >> 128
            );
        }
    }
}
