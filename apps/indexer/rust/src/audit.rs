use serde::Serialize;
use std::{
    collections::VecDeque,
    num::{NonZeroU64, NonZeroUsize},
};
#[derive(Debug, Clone, Serialize)]
pub struct Range {
    pub from: u64,
    pub to: u64,
    pub mode: String,
}
impl Range {
    fn joins(&self, b: &Self) -> bool {
        self.to.checked_add(1) == Some(b.from) && self.mode == b.mode
    }
}
pub struct Queue {
    capacity: NonZeroUsize,
    waiting: VecDeque<Range>,
    recheck: VecDeque<Range>,
    pub moved: u64,
}
fn split(queue: &mut VecDeque<Range>, span: NonZeroU64) -> Option<Range> {
    let first = queue.front_mut()?;
    let end = first.from.saturating_add(span.get() - 1);
    if end >= first.to {
        return queue.pop_front();
    }
    let part = Range {
        to: end,
        ..first.clone()
    };
    first.from = end + 1;
    Some(part)
}
impl Queue {
    pub fn new(capacity: NonZeroUsize) -> Self {
        Self {
            capacity,
            waiting: VecDeque::new(),
            recheck: VecDeque::new(),
            moved: 0,
        }
    }
    pub fn push(&mut self, r: Range) -> Option<Range> {
        self.waiting.push_back(r);
        if self.waiting.len() <= self.capacity.get() {
            return None;
        }
        let oldest = self.waiting.pop_front()?;
        self.moved += 1;
        if let Some(last) = self.recheck.back_mut().filter(|l| l.joins(&oldest)) {
            last.to = oldest.to
        } else {
            self.recheck.push_back(oldest.clone());
            self.compact()
        }
        Some(oldest)
    }
    fn compact(&mut self) {
        if self.recheck.len() > self.capacity.get()
            && let Some(second) = self.recheck.remove(1)
        {
            let first = &mut self.recheck[0];
            first.from = first.from.min(second.from);
            first.to = first.to.max(second.to);
        }
    }
    pub fn restore(&mut self, r: Range) {
        let at = self
            .recheck
            .iter()
            .position(|x| x.from > r.from)
            .unwrap_or(self.recheck.len());
        self.recheck.insert(at, r);
        self.compact()
    }
    pub fn oldest(&self) -> Option<u64> {
        self.waiting
            .iter()
            .chain(&self.recheck)
            .map(|r| r.from)
            .min()
    }
    pub fn recheck(&mut self, span: NonZeroU64) -> Option<Range> {
        split(&mut self.recheck, span)
    }
    pub fn take(&mut self, head: u64, lag: u64, span: NonZeroU64) -> Option<Range> {
        let due = head.checked_sub(lag)?;
        if self.waiting.front()?.to > due {
            return None;
        }
        let mut result = split(&mut self.waiting, span)?;
        while let Some(next) = self.waiting.front() {
            if next.to > due || !result.joins(next) || next.to - result.from >= span.get() {
                break;
            }
            result.to = next.to;
            self.waiting.pop_front();
        }
        Some(result)
    }
}
