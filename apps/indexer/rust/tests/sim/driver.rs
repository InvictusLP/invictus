use super::{invariants::*, world::*};
use invictus_indexer::{
    audit::{Queue, Range},
    follow,
    runtime::{Halt, Phase, Signal, State},
};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug)]
enum Wake {
    Acquire,
    Renew,
    Work,
    Resume,
}
#[derive(Default)]
struct Clock {
    now: u64,
    order: u64,
    timers: BTreeMap<(u64, u64), (usize, Wake)>,
}
impl Clock {
    fn schedule(&mut self, runner: usize, wait: u64, kind: Wake) {
        self.order += 1;
        self.timers
            .insert((self.now + wait, self.order), (runner, kind));
    }
    fn cancel(&mut self, runner: usize) {
        self.timers.retain(|_, (id, _)| *id != runner)
    }
    fn due(&mut self, end: u64) -> Option<(usize, Wake)> {
        if self.timers.first_key_value()?.0.0 > end {
            return None;
        }
        let ((t, _), wake) = self.timers.pop_first()?;
        self.now = t;
        Some(wake)
    }
}

struct Runner {
    state: State,
    queue: Queue,
    reread: bool,
    pending: Option<Pending>,
    backoff: u32,
    crashes: u32,
    halted: bool,
}
fn queue() -> Queue {
    Queue::new(8.try_into().unwrap())
}
impl Runner {
    fn new() -> Self {
        Self {
            state: State::default(),
            queue: queue(),
            reread: false,
            pending: None,
            backoff: 1000,
            crashes: 0,
            halted: false,
        }
    }
}
pub struct Sim {
    rng: Rng,
    clock: Clock,
    provider: Provider,
    db: Storage,
    runners: Vec<Runner>,
    known: bool,
    audit: bool,
    late: bool,
    crash: u32,
    lie: u32,
    pause: u32,
    pub trace: String,
}
fn phase(p: Phase) -> &'static str {
    match p {
        Phase::Booting => "booting",
        Phase::CatchingUp => "catching-up",
        Phase::Polled => "polled",
        Phase::Live => "live",
        Phase::Halted { .. } => "halted",
        Phase::Draining => "draining",
    }
}
impl Sim {
    fn log(&mut self, h: usize, event: &str, detail: &str) {
        if !self.trace.is_empty() {
            self.trace.push('\n')
        }
        self.trace.push_str(&format!(
            r#"{{"t":{},"event":"{event}","holder":"runner-{h}"{detail}}}"#,
            self.clock.now
        ));
    }
    fn feed(&mut self, h: usize, s: Signal) {
        let state = &mut self.runners[h].state;
        let before = state.phase;
        state.apply(s, 20);
        let after = state.phase;
        if before != after {
            self.log(
                h,
                "state",
                &format!(r#","from":"{}","to":"{}""#, phase(before), phase(after)),
            )
        }
    }
    fn acquire(&mut self, h: usize) {
        if !self.db.acquire(h, self.clock.now) {
            self.clock.schedule(h, 5000, Wake::Acquire);
            return;
        }
        self.clock.schedule(h, 5000, Wake::Renew);
        self.runners[h].state = State::default();
        self.feed(h, Signal::Loaded);
        self.db.revision += 1;
        self.log(h, "takeover", "");
        let q = &mut self.runners[h].queue;
        *q = queue();
        if self.audit {
            let to = self.db.height() as u64;
            q.push(Range {
                from: to.saturating_sub(4).max(1),
                to,
                mode: "recheck".into(),
            });
            if self.late && self.known {
                q.push(Range {
                    from: 1,
                    to,
                    mode: "recheck".into(),
                });
            }
        }
        self.clock.schedule(h, 100, Wake::Work);
    }
    fn stop(&mut self, h: usize) {
        self.clock.cancel(h);
        self.db.release(h, self.clock.now);
        let runner = &mut self.runners[h];
        // Even the longest scenario settles inside the simulator's ten-minute crash window.
        runner.crashes += 1;
        if runner.crashes == 5 {
            runner.halted = true;
            self.log(h, "halt", "");
            return;
        }
        runner.backoff = (1000 + self.rng.int(runner.backoff * 3 - 1000)).min(60000);
        let wait = runner.backoff;
        self.log(h, "crash", &format!(r#","restartInMs":{wait}"#));
        self.clock.schedule(h, wait.into(), Wake::Acquire);
    }
    fn audit(&mut self, h: usize) {
        let cp = self.db.height() as u64;
        let runner = &mut self.runners[h];
        if std::mem::take(&mut runner.reread) {
            runner.queue.push(Range {
                from: 1,
                to: cp,
                mode: "recheck".into(),
            });
        }
        let span = 20.try_into().unwrap();
        let (r, cause) = if let Some(r) = runner.queue.take(self.provider.head() as u64, 3, span) {
            (r, "due")
        } else if let Some(r) = runner.queue.recheck(span) {
            (r, "recheck")
        } else {
            return;
        };
        let from = r.from;
        let to = r.to.min(cp);
        let added = self.db.repair(
            h,
            self.clock.now,
            &self.provider,
            from as usize,
            to as usize,
            self.known,
        );
        if added > 0 {
            self.log(
                h,
                "audit-repair",
                &format!(
                    r#","cause":"{cause}","from":{from},"to":{to},"added":{added},"removed":0"#
                ),
            );
        }
    }
    fn flush(&mut self, h: usize, p: Pending) {
        let answer = p.answer;
        let from = self.db.height() as u64 + 1;
        if !self.db.flush(h, self.clock.now, p, self.known) {
            self.log(h, "cas", "");
            return;
        }
        let to = self.db.height() as u64;
        self.log(h, "flush", &format!(r#","to":{to},"answer":{answer}"#));
        if let Some(r) = self.runners[h].queue.push(Range {
            from,
            to,
            mode: "range".into(),
        }) {
            self.log(
                h,
                "audit-overflow",
                &format!(r#","from":{},"to":{}"#, r.from, r.to),
            );
        }
    }
    fn work(&mut self, h: usize) {
        if self.rng.percent(self.crash) {
            self.stop(h);
            return;
        }
        let cp = self.db.height();
        if self.db.hashes[cp] != self.provider.chain[cp].hash {
            if let Some(to) = self.db.fork(&self.provider) {
                assert!(self.db.rollback(to));
                self.log(h, "rollback", &format!(r#","to":{to}"#));
                self.clock.schedule(h, 100, Wake::Work);
            } else {
                self.feed(h, Signal::Halt(Halt::ForkTooDeep));
                self.stop(h)
            }
            return;
        }
        if self.audit {
            self.audit(h)
        }
        let head = self.provider.head();
        self.feed(h, Signal::Lag((head - cp) as u64));
        if let Some(range) = follow::next(Some(cp as u64), head as u64, 0, 20.try_into().unwrap()) {
            let blocks = self.provider.read(
                &mut self.rng,
                range.from as usize,
                range.to as usize,
                self.lie,
            );
            let answer = self.provider.answers;
            if blocks
                .iter()
                .enumerate()
                .any(|(i, b)| b.hash != self.provider.chain[cp + 1 + i].hash)
            {
                self.log(h, "rejected", &format!(r#","answer":{answer}"#));
            } else {
                let p = Pending {
                    blocks,
                    answer,
                    revision: self.db.revision,
                };
                if self.rng.percent(self.pause) {
                    self.runners[h].pending = Some(p);
                    self.log(h, "pause", "");
                    self.clock.schedule(h, 16000, Wake::Resume);
                    return;
                }
                self.flush(h, p);
            }
        }
        self.clock.schedule(h, 100, Wake::Work);
    }
    fn advance(&mut self, ms: u64) {
        let end = self.clock.now + ms;
        while let Some((h, kind)) = self.clock.due(end) {
            match kind {
                Wake::Acquire => self.acquire(h),
                Wake::Renew => {
                    if self.runners[h].pending.is_none() {
                        if self.db.renew(h, self.clock.now) {
                            self.clock.schedule(h, 5000, Wake::Renew)
                        } else {
                            self.log(h, "lease-lost", "");
                            self.stop(h)
                        }
                    }
                }
                Wake::Work => self.work(h),
                Wake::Resume => {
                    let p = self.runners[h].pending.take().unwrap();
                    self.flush(h, p);
                    self.log(h, "lease-lost", "");
                    self.stop(h);
                }
            }
        }
        self.clock.now = end;
    }
    pub fn run(case: &str, seed: u32) -> Self {
        let quiet = case == "quiet";
        let late = matches!(case, "late" | "unaudited" | "quiet");
        let steps = match case {
            "short" => 150,
            "frozen" => 400,
            _ => 300,
        };
        let n = if quiet { 1 } else { 2 };
        let mut sim = Self {
            rng: Rng(seed),
            clock: Clock::default(),
            provider: Provider::new(),
            db: Storage::new(),
            runners: (0..n).map(|_| Runner::new()).collect(),
            known: !late,
            audit: case != "unaudited",
            late,
            crash: if quiet {
                0
            } else if case == "halted" {
                30
            } else {
                2
            },
            lie: if quiet { 0 } else { 10 },
            pause: if case == "frozen" { 2 } else { 0 },
            trace: String::new(),
        };
        for h in 0..n {
            sim.acquire(h)
        }
        for step in 0..steps {
            sim.provider.step(&mut sim.rng, if quiet { 0 } else { 5 });
            if late && step == steps * 2 / 5 {
                sim.known = true;
                sim.trace.push_str(&format!(
                    "\n{{\"t\":{},\"event\":\"source-learnt\",\"pool\":\"pool-c\"}}",
                    sim.clock.now
                ));
                for runner in &mut sim.runners {
                    runner.reread = true
                }
            }
            sim.advance(100);
        }
        sim.crash = 0;
        sim.lie = 0;
        sim.pause = 0;
        for _ in 0..400 {
            if sim.db.height() == sim.provider.head() {
                break;
            }
            sim.advance(1000)
        }
        for _ in 0..60 {
            sim.advance(1000)
        }
        sim
    }
    pub fn halted(&self) -> bool {
        self.runners.iter().all(|r| r.halted)
    }
    pub fn check(&self, case: &str, seed: u32) -> usize {
        let db = &self.db;
        assert!(
            db.moves.iter().all(|&(a, b, r)| movement(a, b, r, 4)),
            "I1 {case} {seed}"
        );
        assert!(
            valid(&db.answers, &self.provider.invalid),
            "I7 {case} {seed}"
        );
        assert!(exclusive(&db.grants, &db.writes), "I8 {case} {seed}");
        assert!(
            db.height() == self.provider.head() || self.halted(),
            "liveness {case} {seed}"
        );
        differing(&db.rows, &self.provider.canonical(db.height()))
    }
}
#[test]
fn clock_cancellation() {
    let mut c = Clock::default();
    c.schedule(0, 1, Wake::Work);
    c.schedule(1, 5, Wake::Work);
    assert_eq!(c.due(1).unwrap().0, 0);
    c.cancel(0);
    assert!(c.due(2).is_none());
    assert_eq!(c.due(6).unwrap().0, 1);
}
#[test]
fn takeover() {
    for takeover in [true, false] {
        let mut db = Storage::new();
        assert!(!db.rollback(99));
        assert!(db.moves.is_empty());
        assert!(db.acquire(0, 0));
        let p = Pending {
            revision: db.revision,
            answer: 1,
            blocks: vec![Mined::default()],
        };
        if takeover {
            assert!(db.acquire(1, 15001));
            db.revision += 1;
        }
        assert_eq!(db.flush(0, 16000, p, true), !takeover);
    }
}
