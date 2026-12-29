//! Trailing calendar minutes through the observed instant, including the partial head minute.
//! The current and preceding frame partition the same set of minute buckets without overlap.
use invictus_protocols::Int;

pub const FRAMES: [(&str, i64); 6] = [
    ("5m", 300),
    ("15m", 900),
    ("30m", 1800),
    ("1h", 3600),
    ("4h", 14400),
    ("1d", 86400),
];

/// Consecutive whole minute buckets on the same side of every frame boundary.
#[derive(Debug)]
pub struct Span {
    pub ms: i64,
    pub totals: Sum,
    pub close: Option<(Int, Int)>,
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct Sum {
    /// USD scaled by 10^72 (36 token and 36 price places).
    pub volume: Option<Int>,
    /// One additional factor of 10^9. No per-swap fee rounding.
    pub fees: Option<Int>,
    pub swaps: u64,
    pub buys: u64,
}

impl Sum {
    fn observed_empty() -> Self {
        Self {
            volume: Some(Int::ZERO),
            fees: Some(Int::ZERO),
            ..Self::default()
        }
    }
    fn add(&mut self, other: &Self) {
        self.swaps += other.swaps;
        self.buys += other.buys;
        for (total, value) in [
            (&mut self.volume, &other.volume),
            (&mut self.fees, &other.fees),
        ] {
            if let Some(value) = value {
                if let Some(total) = total {
                    *total += value;
                }
            } else {
                *total = None;
            }
        }
    }
}

pub fn edges() -> Vec<i64> {
    let mut cuts = vec![0];
    for (_, width) in FRAMES {
        cuts.extend([width, 2 * width]);
    }
    cuts.sort_unstable();
    cuts.dedup();
    cuts
}

/// O(6n) additions and twelve accumulators, independent of event order.
/// Incomplete coverage is different from an observed interval with no trades.
pub fn sums(end: i64, covered_from: i64, spans: &[Span]) -> [[Option<Sum>; 2]; 6] {
    let minute = end.div_euclid(60000) * 60000;
    FRAMES.map(|(_, seconds)| {
        let width = seconds * 1000;
        let mut pair = std::array::from_fn(|j| {
            (covered_from <= minute + 60000 - (j as i64 + 1) * width).then(Sum::observed_empty)
        });
        for span in spans {
            let age = minute.saturating_sub(span.ms);
            if (0..2 * width).contains(&age)
                && let Some(sum) = &mut pair[usize::from(age >= width)]
            {
                sum.add(&span.totals);
            }
        }
        pair
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn check(events: &[(i64, Sum)], start: i64) {
        let mut minutes = BTreeMap::new();
        for (t, event) in events {
            minutes
                .entry(t.div_euclid(60000) * 60000)
                .or_insert_with(Sum::observed_empty)
                .add(event);
        }
        let mut bands = BTreeMap::new();
        let cuts = edges();
        for (ms, v) in minutes {
            let i = cuts.partition_point(|cut| cut * 1000 <= -ms);
            bands
                .entry(i)
                .or_insert_with(|| Span {
                    ms,
                    totals: Sum::observed_empty(),
                    close: None,
                })
                .totals
                .add(&v);
        }
        let spans = bands.into_values().collect::<Vec<_>>();
        for ((_, seconds), pair) in FRAMES.into_iter().zip(sums(59999, start, &spans)) {
            for (j, got) in pair.into_iter().enumerate() {
                let hi = 60000 - (j as i64) * seconds * 1000;
                let lo = hi - seconds * 1000;
                let raw: Vec<_> = events.iter().filter(|(t, _)| *t >= lo && *t < hi).collect();
                let expected = (start <= lo).then(|| Sum {
                    swaps: raw.len() as u64,
                    buys: raw.iter().filter(|(_, s)| s.buys > 0).count() as u64,
                    volume: raw.iter().map(|(_, s)| s.volume.clone()).sum(),
                    fees: raw.iter().map(|(_, s)| s.fees.clone()).sum(),
                });
                assert_eq!(got, expected);
            }
        }
    }
    #[test]
    fn fifty_thousand_swaps_match_every_raw_frame() {
        let events = (0..50000)
            .map(|n| {
                (
                    59999 - n * 3456,
                    Sum {
                        volume: Some(Int::from(n + 1) << 96usize),
                        fees: Some(Int::from(n + 1) * 3),
                        swaps: 1,
                        buys: (n % 2) as u64,
                    },
                )
            })
            .collect::<Vec<_>>();
        check(&events, -172800000);
    }
    #[test]
    fn random_reorgs_and_missing_prices_match_raw_events() {
        let mut seed = 17u64;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            seed >> 32
        };
        let mut events = Vec::new();
        for _ in 0..128 {
            let fork = 60000 - (next() % 172800000) as i64;
            events.retain(|(t, _)| *t < fork);
            for _ in 0..100 {
                events.push((
                    fork + (next() as i64 % (60000 - fork)),
                    Sum {
                        buys: next() % 2,
                        swaps: 1,
                        volume: (!next().is_multiple_of(23)).then(|| Int::from(next()) << 96usize),
                        fees: (!next().is_multiple_of(31)).then(|| Int::from(next()) << 128usize),
                    },
                ));
            }
            check(&events, -(next() as i64 % 200000000));
        }
    }
}
