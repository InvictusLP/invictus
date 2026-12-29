//! Whole UTC seconds in half-open ranges. Only complete days before indexer coverage are eligible.
use serde::{Deserialize, Serialize};

const DAY: u64 = 86_400;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Range {
    pub from: u64,
    pub to: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Held {
    pub history: Vec<Range>,
    pub provider: Vec<Range>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub own_start: Option<u64>,
    pub created_at: Option<u64>,
    pub now: u64,
    pub replay_days: u32,
    pub provider_days: u32,
    pub held: Held,
}

#[derive(Default, Debug, Serialize, PartialEq)]
pub struct Plan {
    pub replay: Vec<Range>,
    pub provider: Vec<Range>,
}

fn valid(ranges: &[Range]) -> bool {
    ranges
        .iter()
        .all(|r| r.from < r.to && r.from.is_multiple_of(DAY) && r.to.is_multiple_of(DAY))
        && ranges.windows(2).all(|p| p[0].to <= p[1].from)
}

fn missing(mut from: u64, to: u64, held: &[Range]) -> Vec<Range> {
    let mut gaps = Vec::new();
    for range in held {
        if from >= to || range.from >= to {
            break;
        }
        if range.from > from {
            gaps.push(Range {
                from,
                to: range.from,
            });
        }
        from = from.max(range.to);
    }
    if from < to {
        gaps.push(Range { from, to });
    }
    gaps
}

impl Input {
    /// O(history + provider) time and space. Subtract provider bars only outside the replay window.
    pub fn plan(&self) -> Option<Plan> {
        let Some(start) = self.own_start else {
            return Some(Plan::default());
        };
        let Held { history, provider } = &self.held;
        if !valid(history) || !valid(provider) {
            return None;
        }
        let earliest = self
            .created_at
            .unwrap_or(0)
            .div_ceil(DAY)
            .checked_mul(DAY)?;
        let end = start / DAY * DAY;
        let split = end.saturating_sub(u64::from(self.replay_days) * DAY);
        let first = self
            .now
            .div_ceil(DAY)
            .saturating_sub(u64::from(self.provider_days))
            .checked_mul(DAY)?;
        let replay = missing(earliest.max(split), end, history);
        let mut all = Vec::with_capacity(history.len() + provider.len());
        let mut left = history.iter().peekable();
        let mut right = provider.iter().peekable();
        while let (Some(h), Some(p)) = (left.peek(), right.peek()) {
            all.push(if h.from <= p.from {
                *left.next()?
            } else {
                *right.next()?
            });
        }
        all.extend(left.copied());
        all.extend(right.copied());
        Some(Plan {
            replay,
            provider: missing(first.max(earliest), split, &all),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn typescript_plans() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../tests/fixtures/history.json")).unwrap();
        for case in cases {
            let input: Input = serde_json::from_value(case["input"].clone()).unwrap();
            assert_eq!(
                serde_json::to_value(input.plan().unwrap()).unwrap(),
                case["expected"]
            );
        }
    }

    #[test]
    fn compare_all_six_day_coverages_to_day_by_day() {
        let days = |mask: u32| {
            (0..6)
                .filter(|day| mask & (1 << day) != 0)
                .map(|d| Range {
                    from: d * DAY,
                    to: (d + 1) * DAY,
                })
                .collect()
        };
        for h in 0..64 {
            for p in 0..64 {
                let plan = Input {
                    own_start: Some(6 * DAY + 1),
                    created_at: None,
                    now: 6 * DAY,
                    replay_days: 2,
                    provider_days: 6,
                    held: Held {
                        history: days(h),
                        provider: days(p),
                    },
                }
                .plan()
                .unwrap();
                for d in 0..6 {
                    let covers =
                        |rs: &[Range]| rs.iter().any(|r| (r.from..r.to).contains(&(d * DAY)));
                    assert_eq!(covers(&plan.replay), d >= 4 && h & (1 << d) == 0);
                    assert_eq!(covers(&plan.provider), d < 4 && (h | p) & (1 << d) == 0);
                }
            }
        }
    }
}
