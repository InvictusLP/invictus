//! Six trailing windows and their predecessors. A swap on a boundary belongs
//! to the earlier interval. USD is scaled by 10^72 (36 token and 36 price places).
use invictus_protocols::Int;

pub const FRAMES: [(&str, i64); 6] = [
    ("5m", 300),
    ("15m", 900),
    ("30m", 1800),
    ("1h", 3600),
    ("4h", 14400),
    ("1d", 86400),
];

pub struct Swap {
    pub ms: i64,
    pub buy: bool,
    pub amount: Option<Int>,
    pub input: Option<Int>,
    pub fee_ppb: Option<u32>,
}

#[derive(Debug, PartialEq)]
pub struct Sum {
    pub volume: Option<Int>,
    /// One additional factor of 10^9. No per-swap fee rounding.
    pub fees: Option<Int>,
    pub swaps: usize,
    pub buys: usize,
}

impl Default for Sum {
    fn default() -> Self {
        Self {
            volume: Some(Int::ZERO),
            fees: Some(Int::ZERO),
            swaps: 0,
            buys: 0,
        }
    }
}
impl Sum {
    fn add(&mut self, s: &Swap) {
        self.swaps += 1;
        self.buys += usize::from(s.buy);
        if let Some(amount) = &s.amount {
            if let Some(total) = &mut self.volume {
                *total += amount;
            }
        } else {
            self.volume = None;
        }
        if let (Some(input), Some(rate)) = (&s.input, s.fee_ppb) {
            if let Some(total) = &mut self.fees {
                *total += input * rate;
            }
        } else {
            self.fees = None;
        }
    }
}

/// O(6n) additions and twelve accumulators, independent of event order.
/// Incomplete coverage is different from an observed interval with no trades.
pub fn sums(end: i64, covered_from: i64, swaps: &[Swap]) -> [[Option<Sum>; 2]; 6] {
    FRAMES.map(|(_, seconds)| {
        let width = seconds * 1000;
        let mut pair = std::array::from_fn(|j| {
            (covered_from <= end.saturating_sub((j as i64 + 1) * width)).then(Sum::default)
        });
        for swap in swaps {
            let age = end.saturating_sub(swap.ms);
            if (0..2 * width).contains(&age)
                && let Some(sum) = &mut pair[usize::from(age >= width)]
            {
                sum.add(swap);
            }
        }
        pair
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sums_match_independent_interval_filters() {
        let mut seed = 17u64;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            seed >> 32
        };
        for n in 0..128 {
            let swaps: Vec<_> = (0..n)
                .map(|i| Swap {
                    ms: if i < 12 {
                        -(i % 2 + 1) * FRAMES[i as usize / 2].1 * 1000
                    } else {
                        (next() % 200_000_000) as i64 - 190_000_000
                    },
                    buy: next() % 2 == 1,
                    amount: (!next().is_multiple_of(23)).then(|| Int::from(next()) << 96usize),
                    input: (!next().is_multiple_of(31)).then(|| Int::from(next()) << 128usize),
                    fee_ppb: (!next().is_multiple_of(17)).then(|| (next() % 10000000) as u32),
                })
                .collect();
            let start = -(next() as i64 % 200_000_000);
            for ((_, seconds), pair) in FRAMES.into_iter().zip(sums(0, start, &swaps)) {
                for (j, got) in pair.into_iter().enumerate() {
                    let hi = -(j as i64) * seconds * 1000;
                    let lo = hi - seconds * 1000;
                    let events: Vec<_> = swaps.iter().filter(|s| s.ms > lo && s.ms <= hi).collect();
                    let expected = (start <= lo).then(|| Sum {
                        swaps: events.len(),
                        buys: events.iter().filter(|s| s.buy).count(),
                        volume: events.iter().map(|s| s.amount.clone()).sum(),
                        fees: events
                            .iter()
                            .map(|s| Some(s.input.as_ref()? * s.fee_ppb?))
                            .sum(),
                    });
                    assert_eq!(got, expected);
                }
            }
        }
    }
}
