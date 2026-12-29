use std::{
    collections::{HashMap, VecDeque},
    num::NonZeroU64,
};
pub type Hash = [u8; 32];
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Block {
    pub height: u64,
    pub hash: Hash,
}
pub struct Committed {
    bound: NonZeroU64,
    blocks: VecDeque<Block>,
}
impl Committed {
    pub fn new(bound: NonZeroU64) -> Self {
        Self {
            bound,
            blocks: VecDeque::new(),
        }
    }
    pub fn record(&mut self, b: Block) -> Result<(), &'static str> {
        if let Some(last) = self.blocks.front() {
            if b.height < last.height {
                return Err("descending committed block");
            }
            if b.height == last.height {
                self.blocks.pop_front();
            }
        }
        self.blocks.push_front(b);
        while self
            .blocks
            .back()
            .is_some_and(|x| b.height - x.height > self.bound.get())
        {
            self.blocks.pop_back();
        }
        Ok(())
    }
    pub fn truncate(&mut self, height: u64) {
        while self.blocks.front().is_some_and(|b| b.height > height) {
            self.blocks.pop_front();
        }
    }
    /// Search only recorded hashes. O(log n) initial probes, then at most 16 per narrowing round.
    pub fn find(
        &self,
        mut read: impl FnMut(&[u64]) -> Result<HashMap<u64, Hash>, &'static str>,
    ) -> Result<Option<Block>, &'static str> {
        let n = self.blocks.len();
        if n == 0 {
            return Ok(None);
        }
        let mut probes: Vec<_> = (0..8.min(n)).collect();
        let mut i = 8;
        while i < n {
            probes.push(i);
            i *= 2
        }
        if probes.last() != Some(&(n - 1)) {
            probes.push(n - 1)
        }
        let (mut start, mut end) = (0, n);
        loop {
            let heights: Vec<_> = probes.iter().map(|i| self.blocks[*i].height).collect();
            let hashes = read(&heights)?;
            for i in probes {
                let b = self.blocks[i];
                if hashes.get(&b.height) == Some(&b.hash) {
                    end = end.min(i)
                } else {
                    start = start.max(i + 1)
                }
            }
            if start > end {
                return Err("the chain changed during the fork search");
            }
            if start == end {
                return Ok(self.blocks.get(end).copied());
            }
            let gap = end - start;
            probes = if gap <= 16 {
                (start..end).collect()
            } else {
                (1..=16).map(|i| start + i * gap / 17).collect()
            };
        }
    }
}
