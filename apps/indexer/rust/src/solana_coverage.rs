//! Coverage classification for an externally verified Solana scan range.
//! Archive-only logs cannot establish a complete range.
use std::collections::BTreeMap;

const MINUTE: i64 = 60;
const MAX_BUCKETS: i64 = 1440;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Disposition {
    Indexed,
    UnsupportedTransferFee,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwapObservation {
    pub slot: u64,
    pub transaction_index: u32,
    pub event_index: u32,
    pub unix_seconds: i64,
    pub disposition: Disposition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bucket {
    NoTrades,
    Indexed { trades: u32 },
    Incomplete { indexed: u32, refused: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InvalidRange {
    UnalignedOrOutOfBounds,
    EventOutsideRange,
    InvalidPosition,
    Overflow,
}

/// Returns classifications for the explicitly scanned, half-open range.
/// The caller must prove scan completeness and pool identity independently;
/// neither timestamp proximity nor this function supplies that proof.
pub fn classify_scanned_range(
    start: i64,
    end: i64,
    observations: &[SwapObservation],
) -> Result<Vec<(i64, Bucket)>, InvalidRange> {
    let Some(span) = end.checked_sub(start) else {
        return Err(InvalidRange::UnalignedOrOutOfBounds);
    };
    if start < 0
        || start % MINUTE != 0
        || end % MINUTE != 0
        || !(MINUTE..=MAX_BUCKETS * MINUTE).contains(&span)
    {
        return Err(InvalidRange::UnalignedOrOutOfBounds);
    }
    let mut counts: BTreeMap<i64, (u32, u32)> = BTreeMap::new();
    let mut previous = None;
    for x in observations {
        let position = (x.slot, x.transaction_index, x.event_index);
        if x.slot == 0 || previous.is_some_and(|p| position <= p) {
            return Err(InvalidRange::InvalidPosition);
        }
        if !(start..end).contains(&x.unix_seconds) {
            return Err(InvalidRange::EventOutsideRange);
        }
        previous = Some(position);
        let key = x.unix_seconds - x.unix_seconds % MINUTE;
        let pair = counts.entry(key).or_default();
        let current = match x.disposition {
            Disposition::Indexed => &mut pair.0,
            Disposition::UnsupportedTransferFee => &mut pair.1,
        };
        *current = current.checked_add(1).ok_or(InvalidRange::Overflow)?;
    }
    Ok((start..end)
        .step_by(MINUTE as usize)
        .map(|minute| {
            let (indexed, refused) = counts.remove(&minute).unwrap_or_default();
            let bucket = match (indexed, refused) {
                (0, 0) => Bucket::NoTrades,
                (trades, 0) => Bucket::Indexed { trades },
                _ => Bucket::Incomplete { indexed, refused },
            };
            (minute, bucket)
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepted_rows_cannot_bridge_an_identified_refusal() {
        let mut input = [
            SwapObservation {
                slot: 10,
                transaction_index: 0,
                event_index: 0,
                unix_seconds: 604,
                disposition: Disposition::Indexed,
            },
            SwapObservation {
                slot: 11,
                transaction_index: 0,
                event_index: 0,
                unix_seconds: 726,
                disposition: Disposition::UnsupportedTransferFee,
            },
            SwapObservation {
                slot: 12,
                transaction_index: 0,
                event_index: 0,
                unix_seconds: 782,
                disposition: Disposition::Indexed,
            },
        ];
        let expected = vec![
            (600, Bucket::Indexed { trades: 1 }),
            (660, Bucket::NoTrades),
            (
                720,
                Bucket::Incomplete {
                    indexed: 0,
                    refused: 1,
                },
            ),
            (780, Bucket::Indexed { trades: 1 }),
        ];
        assert_eq!(classify_scanned_range(600, 840, &input), Ok(expected));
        input[2].slot = 11;
        assert_eq!(
            classify_scanned_range(600, 840, &input),
            Err(InvalidRange::InvalidPosition)
        );
        input[2].slot = 12;
        input[2].unix_seconds = 840;
        assert_eq!(
            classify_scanned_range(600, 840, &input),
            Err(InvalidRange::EventOutsideRange)
        );
        assert_eq!(
            classify_scanned_range(601, 840, &[]),
            Err(InvalidRange::UnalignedOrOutOfBounds)
        );
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChartBucket<T> {
    Traded(T),
    CheckedNoTrades,
    Missing,
}

/// A known refusal overrides both stored and external candle candidates. Missing
/// source minutes also fail closed. No label depends on a missing candle row.
pub fn chart_bucket<T>(
    at: i64,
    seconds: i64,
    evidence: &BTreeMap<i64, Bucket>,
    candidate: Option<T>,
) -> ChartBucket<T> {
    if at < 0 || !(1..=86_400).contains(&seconds) || at % seconds != 0 {
        return ChartBucket::Missing;
    }
    let Some(end) = at.checked_add(seconds) else {
        return ChartBucket::Missing;
    };
    let first = at - at % MINUTE;
    let mut indexed = false;
    for minute in (first..end).step_by(MINUTE as usize) {
        match evidence.get(&minute) {
            Some(Bucket::NoTrades) => {}
            Some(Bucket::Indexed { trades }) if *trades > 0 => indexed = true,
            _ => return ChartBucket::Missing,
        }
    }
    match (indexed, candidate) {
        (true, Some(value)) => ChartBucket::Traded(value),
        (false, None) => ChartBucket::CheckedNoTrades,
        _ => ChartBucket::Missing,
    }
}
