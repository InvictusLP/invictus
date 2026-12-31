use super::invariants::{Grant, Row, Rows};
use invictus_indexer::fork::{Block, Committed, Hash};
use std::collections::BTreeSet;

pub struct Rng(pub u32);
impl Rng {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        t ^ (t >> 14)
    }
    pub fn int(&mut self, n: u32) -> u32 {
        ((u64::from(self.next()) * u64::from(n)) >> 32) as u32
    }
    pub fn percent(&mut self, n: u32) -> bool {
        self.int(100) < n
    }
}

#[derive(Clone, Default)]
pub struct Mined {
    pub hash: Hash,
    pub logs: Vec<Row>,
}
pub struct Provider {
    pub chain: Vec<Mined>,
    pub answers: u64,
    pub invalid: BTreeSet<u64>,
}
impl Provider {
    pub fn new() -> Self {
        Self {
            chain: vec![Mined::default()],
            answers: 0,
            invalid: BTreeSet::new(),
        }
    }
    pub fn head(&self) -> usize {
        self.chain.len() - 1
    }
    pub fn mine(&mut self, rng: &mut Rng) {
        let mut hash = [0; 32];
        hash[..8].copy_from_slice(&(self.chain.len() as u64).to_le_bytes());
        hash[8..12].copy_from_slice(&rng.int(1_000_000).to_le_bytes());
        let logs = (0..rng.int(4))
            .map(|_| (rng.int(3), rng.int(1_000_000)))
            .collect();
        self.chain.push(Mined { hash, logs });
    }
    pub fn step(&mut self, rng: &mut Rng, reorg: u32) {
        if rng.percent(80) {
            self.mine(rng)
        }
        if rng.percent(reorg) && self.head() > 4 {
            let depth = 1 + rng.int(2) as usize;
            self.chain.truncate(self.chain.len() - depth);
            for _ in 0..=depth {
                self.mine(rng)
            }
        }
    }
    pub fn read(&mut self, rng: &mut Rng, from: usize, to: usize, lie: u32) -> Vec<Mined> {
        self.answers += 1;
        let mut blocks = self.chain[from..=to].to_vec();
        if rng.percent(lie) {
            self.invalid.insert(self.answers);
            let i = rng.int(blocks.len() as u32) as usize;
            blocks[i].hash[31] = 1;
        }
        blocks
    }
    pub fn canonical(&self, to: usize) -> Rows {
        self.chain
            .iter()
            .take(to + 1)
            .enumerate()
            .flat_map(|(h, b)| b.logs.iter().enumerate().map(move |(i, &v)| ((h, i), v)))
            .collect()
    }
}

pub struct Pending {
    pub blocks: Vec<Mined>,
    pub revision: u64,
    pub answer: u64,
}
pub struct Storage {
    pub hashes: Vec<Hash>,
    pub rows: Rows,
    pub revision: u64,
    pub grants: Vec<Grant>,
    pub writes: Vec<(usize, u64)>,
    pub answers: Vec<u64>,
    pub moves: Vec<(usize, usize, bool)>,
}
impl Storage {
    pub fn new() -> Self {
        Self {
            hashes: vec![[0; 32]],
            rows: Rows::new(),
            revision: 0,
            grants: vec![],
            writes: vec![],
            answers: vec![],
            moves: vec![],
        }
    }
    pub fn height(&self) -> usize {
        self.hashes.len() - 1
    }
    pub fn acquire(&mut self, h: usize, now: u64) -> bool {
        if self.grants.last().is_some_and(|g| g.2 > now) {
            return false;
        }
        self.grants.push((h, now, now + 15000));
        true
    }
    pub fn renew(&mut self, h: usize, now: u64) -> bool {
        if let Some(g) = self.grants.last_mut()
            && g.0 == h
            && g.2 > now
        {
            g.2 = now + 15000;
            true
        } else {
            false
        }
    }
    pub fn release(&mut self, h: usize, now: u64) {
        if let Some(g) = self.grants.last_mut()
            && g.0 == h
        {
            g.2 = g.2.min(now)
        }
    }
    pub fn flush(&mut self, h: usize, now: u64, p: Pending, known: bool) -> bool {
        if self.revision != p.revision {
            return false;
        }
        let before = self.height();
        for b in p.blocks {
            self.hashes.push(b.hash);
            let height = self.height();
            for (i, row) in b.logs.into_iter().enumerate() {
                if known || row.0 != 2 {
                    self.rows.entry((height, i)).or_insert(row);
                }
            }
        }
        self.moves.push((before, self.height(), false));
        self.revision += 1;
        self.writes.push((h, now));
        self.answers.push(p.answer);
        true
    }
    pub fn fork(&self, provider: &Provider) -> Option<usize> {
        let mut committed = Committed::new(4.try_into().unwrap());
        for height in self.height().saturating_sub(4)..=self.height() {
            committed
                .record(Block {
                    height: height as u64,
                    hash: self.hashes[height],
                })
                .unwrap();
        }
        committed
            .find(|heights| {
                Ok(heights
                    .iter()
                    .map(|&n| (n, provider.chain[n as usize].hash))
                    .collect())
            })
            .unwrap()
            .map(|b| b.height as usize)
    }
    pub fn rollback(&mut self, to: usize) -> bool {
        if to > self.height() {
            return false;
        }
        self.moves.push((self.height(), to, true));
        self.hashes.truncate(to + 1);
        self.rows.retain(|&(n, _), _| n <= to);
        self.revision += 1;
        true
    }
    /// The simulated receipt exists exactly when the transaction's block is
    /// canonical. An absent receipt never authorizes deletion.
    pub fn repair(
        &mut self,
        h: usize,
        now: u64,
        provider: &Provider,
        from: usize,
        to: usize,
        known: bool,
    ) -> usize {
        let before = self.rows.len();
        for n in from..=to {
            let b = &provider.chain[n];
            if self.hashes[n] != b.hash {
                continue;
            }
            for (i, &row) in b.logs.iter().enumerate() {
                if known || row.0 != 2 {
                    self.rows.entry((n, i)).or_insert(row);
                }
            }
        }
        let count = self.rows.len() - before;
        if count > 0 {
            self.writes.push((h, now));
            self.revision += 1;
        }
        count
    }
}
