//! Exact swap candles. Fold complete sets of stored swaps, never just the delta
//! of a minute. A missing price is not a zero-price trade.
use crate::batch::{Event, Swap};
use invictus_protocols::{
    Int, Ratio, Result, bin::bin_price, meteora::dlmm, product::reserve_price,
    tick::sqrt_price_to_price,
};
use std::collections::BTreeMap;

/// Where a protocol counts its bins from. The same id is a different price in each.
#[derive(Clone, Copy, Debug)]
pub enum BinStep {
    /// Liquidity Book: ids are unsigned and 2^23 is a price of one.
    Offset(u16),
    /// Meteora DLMM: ids are signed and zero is a price of one.
    Signed(u16),
}
#[derive(Clone, Copy)]
pub struct Scale {
    pub decimals: [u8; 2],
    pub by_amounts: bool,
    pub bin_step: Option<BinStep>,
}
pub const INTERVALS: [(&str, u64); 6] = [
    ("1m", 60),
    ("5m", 300),
    ("15m", 900),
    ("30m", 1800),
    ("1h", 3600),
    ("1d", 86400),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Candle {
    pub first: u128,
    pub last: u128,
    pub open: Ratio,
    pub high: Ratio,
    pub low: Ratio,
    pub close: Ratio,
    pub volume: [Int; 2],
    pub trades: u64,
}
fn abs(x: &Int) -> Int {
    if x < &Int::ZERO { -x } else { x.clone() }
}
fn less(a: &Ratio, b: &Ratio) -> bool {
    &a.numerator * &b.denominator < &b.numerator * &a.denominator
}

/// Store at 36 decimals, rounded away from zero.
pub fn price_text(price: &Ratio) -> Result<String> {
    let Ratio {
        numerator: n,
        denominator: d,
    } = price;
    if n <= &Int::ZERO || d <= &Int::ZERO {
        return Err("invalid candle price");
    }
    let scaled: Int = (n * Int::from(10).pow(36) + d - 1) / d;
    let mut digits = format!("{scaled:037}");
    digits.insert(digits.len() - 36, '.');
    Ok(digits)
}
impl Candle {
    pub fn of(e: &Event<Swap>, scale: Scale) -> Result<Option<Self>> {
        Self::from_swap(e.at.revision(), &e.data.amounts, &e.data.after, scale)
    }
    pub fn from_swap(
        rev: u128,
        amounts: &[Int; 2],
        d: &crate::batch::Draft,
        scale: Scale,
    ) -> Result<Option<Self>> {
        let [a, b] = scale.decimals;
        let volume = amounts.each_ref().map(abs);
        let price = if scale.by_amounts || d.sqrt_price.is_none() && d.reserves.is_some() {
            let [x, y] = if scale.by_amounts {
                &volume
            } else {
                d.reserves.as_ref().ok_or("missing reserves")?
            };
            if x == &Int::ZERO || y == &Int::ZERO {
                return Ok(None);
            }
            reserve_price(x.clone(), y.clone(), a, b)?
        } else if let Some(p) = &d.sqrt_price {
            sqrt_price_to_price(p.clone(), a, b)?
        } else if let (Some(id), Some(step)) = (d.active_bin, scale.bin_step) {
            match step {
                BinStep::Offset(step) => {
                    bin_price(id.try_into().map_err(|_| "negative bin id")?, step, a, b)?
                }
                BinStep::Signed(step) => {
                    let raw = dlmm::bin_price(id, step)?.ok_or("bin id out of range")?;
                    dlmm::bin_price_to_price(raw, a, b)?
                }
            }
        } else {
            return Err("swap has no price");
        };
        Ok(Some(Self {
            first: rev,
            last: rev,
            open: price.clone(),
            high: price.clone(),
            low: price.clone(),
            close: price,
            volume,
            trades: 1,
        }))
    }
    pub fn merge(&mut self, b: &Self) -> Result<()> {
        self.trades = self
            .trades
            .checked_add(b.trades)
            .ok_or("trade count overflow")?;
        if b.first < self.first {
            self.first = b.first;
            self.open = b.open.clone()
        }
        if b.last > self.last {
            self.last = b.last;
            self.close = b.close.clone()
        }
        if less(&self.high, &b.high) {
            self.high = b.high.clone()
        }
        if less(&b.low, &self.low) {
            self.low = b.low.clone()
        }
        for (a, v) in self.volume.iter_mut().zip(&b.volume) {
            *a += v
        }
        Ok(())
    }
}
pub type Buckets = BTreeMap<(String, &'static str, u64), Candle>;
/// O(n log b) for n swaps and b output buckets. Coarser opens and closes
/// follow the time of the finer candle, even when revisions run backwards.
pub fn fold<'a>(
    events: impl IntoIterator<Item = &'a Event<Swap>>,
    scale: impl Fn(&str) -> Option<Scale>,
) -> Result<Buckets> {
    let mut out = Buckets::new();
    for e in events {
        let Some(scale) = scale(&e.pool) else {
            continue;
        };
        let Some(c) = Candle::of(e, scale)? else {
            continue;
        };
        insert(&mut out, &e.pool, "1m", e.at.time_ms / 60000 * 60, &c)?;
    }
    for from in ["1m", "1h"] {
        let finer: Vec<_> = out
            .iter()
            .filter(|((_, i, _), _)| *i == from)
            .map(|((p, _, t), c)| (p.clone(), *t, c.clone()))
            .collect();
        for (pool, time, mut candle) in finer {
            candle.first = time.into();
            candle.last = time.into();
            let intervals = if from == "1m" {
                &INTERVALS[1..5]
            } else {
                &INTERVALS[5..]
            };
            for &(interval, len) in intervals {
                insert(&mut out, &pool, interval, time / len * len, &candle)?;
            }
        }
    }
    Ok(out)
}
fn insert(
    out: &mut Buckets,
    pool: &str,
    interval: &'static str,
    time: u64,
    c: &Candle,
) -> Result<()> {
    use std::collections::btree_map::Entry;
    match out.entry((pool.to_owned(), interval, time)) {
        Entry::Occupied(mut entry) => entry.get_mut().merge(c)?,
        Entry::Vacant(entry) => {
            entry.insert(c.clone());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::batch::Draft;

    #[test]
    fn each_protocol_counts_its_bins_from_its_own_center() {
        let price = |id, bin_step| {
            let after = Draft {
                active_bin: Some(id),
                ..Default::default()
            };
            let scale = Scale {
                decimals: [9, 6],
                by_amounts: false,
                bin_step: Some(bin_step),
            };
            Candle::from_swap(0, &[Int::from(1), Int::from(-1)], &after, scale)
                .map(|c| price_text(&c.unwrap().close).unwrap())
        };
        // 1.01^-70 = 0.498315 and 1.01^70 = 2.006763, times 10^(9-6).
        for (id, want) in [(-70, "498.31"), (0, "1000.0000"), (70, "2006.76")] {
            let signed = price(id, BinStep::Signed(100)).unwrap();
            assert!(signed.starts_with(want), "{id}: {signed}");
            let offset = price(id + (1 << 23), BinStep::Offset(100)).unwrap();
            assert!(offset.starts_with(want), "{id}: {offset}");
        }
        assert!(price(-1, BinStep::Offset(100)).is_err());
    }
}
