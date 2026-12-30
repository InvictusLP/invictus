//! Range planning and ancestry checks before any event can enter a batch.
use crate::fork::{Block, Hash};
use std::num::NonZeroU64;

#[derive(Debug, PartialEq, Eq, serde::Serialize, Clone, Copy)]
pub struct Range {
    pub from: u64,
    pub to: u64,
}

pub fn next(checkpoint: Option<u64>, head: u64, margin: u64, span: NonZeroU64) -> Option<Range> {
    let from = match checkpoint {
        Some(n) => n.checked_add(1)?,
        None => 0,
    };
    let to = head
        .checked_sub(margin)?
        .min(from.saturating_add(span.get() - 1));
    (from <= to).then_some(Range { from, to })
}

pub struct Span {
    current: u64,
    max: u64,
    /// The widest range a node took after it refused a wider one.
    limit: Option<u64>,
}
impl Span {
    pub fn new(max: u64, ring: u64) -> Result<Self, &'static str> {
        if max == 0 || max > ring {
            return Err("maxSpan must be between 1 and the ring size");
        }
        Ok(Self {
            current: max,
            max,
            limit: None,
        })
    }
    pub fn get(&self) -> u64 {
        self.limit.map_or(self.current, |n| n.min(self.current))
    }
    pub fn limit(&self) -> Option<u64> {
        self.limit
    }
    pub fn accepted(&mut self, width: u64) {
        self.limit = Some(self.limit.map_or(width, |n| n.min(width)));
    }
    pub fn reset(&mut self) {
        self.current = self.max;
        self.limit = None;
    }
    /// Only successful log reads change the span. A bloom miss leaves it alone.
    pub fn observed(&mut self, halved: bool, step: u64) {
        self.current = if halved {
            (self.get() / 2).max(1)
        } else {
            self.current.saturating_add(step).min(self.max)
        };
    }
}
#[derive(Debug, Clone, Copy)]
pub struct Header {
    pub block: Block,
    pub parent: Hash,
    pub time_ms: u64,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Link {
    Extend(Block),
    Fork,
}
impl Range {
    /// O(n) over n headers. Mixed forks inside an answer must never trigger rollback.
    pub fn link(self, cp: Block, headers: &[Header]) -> Result<Link, &'static str> {
        let (Some(first), Some(last)) = (headers.first(), headers.last()) else {
            return Err("empty range");
        };
        if cp.height.checked_add(1) != Some(self.from)
            || first.block.height != self.from
            || last.block.height != self.to
            || headers.windows(2).any(|w| {
                w[0].block.height.checked_add(1) != Some(w[1].block.height)
                    || w[0].block.hash != w[1].parent
            })
        {
            return Err("range headers do not form one chain");
        }
        Ok(if first.parent == cp.hash {
            Link::Extend(last.block)
        } else {
            Link::Fork
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ancestry() {
        let block = |height: u64| Block {
            height,
            hash: [height as u8; 32],
        };
        let header = |n| Header {
            block: block(n),
            parent: block(n - 1).hash,
            time_ms: n,
        };
        let r = Range { from: 1, to: 3 };
        let mut h = [header(1), header(2), header(3)];
        assert_eq!(r.link(block(0), &h), Ok(Link::Extend(block(3))));
        h[0].parent = [7; 32];
        assert_eq!(r.link(block(0), &h), Ok(Link::Fork));
        h[1].parent = [9; 32];
        assert!(r.link(block(0), &h).is_err());
        assert!(r.link(block(0), &h[..1]).is_err());
    }
}
