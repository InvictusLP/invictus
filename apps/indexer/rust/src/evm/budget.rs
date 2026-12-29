//! One bucket per chain, shared by primary, fallback and independent audit.
//! Credit is measured in call-milliseconds per month, retaining fractions.
use serde::Deserialize;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const MONTH: u64 = 30 * 24 * 60 * 60 * 1000;
#[derive(Clone, Copy, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(crate) struct Policy {
    pub monthly_calls: u64,
    pub burst: u64,
    pub batch_size: usize,
    pub max_range: Option<std::num::NonZeroU64>,
    pub request_ms: u64,
    pub watched_ms: u64,
    pub normal_ms: u64,
    pub idle_ms: u64,
    pub retry_ms: u64,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            monthly_calls: 1_250_000,
            burst: 24,
            batch_size: 3,
            max_range: None,
            request_ms: 2_000,
            watched_ms: 1_000,
            normal_ms: 4_000,
            idle_ms: 16_000,
            retry_ms: 250,
        }
    }
}
impl Policy {
    pub fn valid(self) -> bool {
        (10_000..=100_000_000).contains(&self.monthly_calls)
            && (3..=256).contains(&self.burst)
            && (1..=3).contains(&self.batch_size)
            && (100..=2000).contains(&self.request_ms)
            && (10..=2000).contains(&self.retry_ms)
            && (100..=self.normal_ms).contains(&self.watched_ms)
            && (self.normal_ms..=300_000).contains(&self.idle_ms)
    }
    pub fn period(self, watched: bool, empty: bool) -> u64 {
        if watched {
            self.watched_ms
        } else if empty {
            self.idle_ms
        } else {
            self.normal_ms
        }
    }
}
pub(crate) struct Bucket {
    policy: Policy,
    chain: String,
    last: Instant,
    credit: u64,
    waits: u64,
    calls: u64,
    slowed_ms: u64,
}
pub(crate) type Shared = Arc<Mutex<Bucket>>;
impl Bucket {
    pub fn new(chain: String, policy: Policy) -> Shared {
        Arc::new(Mutex::new(Self {
            policy,
            chain,
            last: Instant::now(),
            credit: policy.burst * MONTH,
            waits: 0,
            calls: 0,
            slowed_ms: 0,
        }))
    }
    pub fn configure(&mut self, policy: Policy) {
        self.refill(Instant::now());
        self.policy = policy;
        self.credit = self.credit.min(policy.burst * MONTH);
    }
    fn refill(&mut self, now: Instant) {
        let ms = now
            .saturating_duration_since(self.last)
            .as_millis()
            .min(u128::from(MONTH)) as u64;
        self.credit = (self.credit + ms * self.policy.monthly_calls).min(self.policy.burst * MONTH);
        self.last += Duration::from_millis(ms);
    }
    fn wait(&self, count: u64) -> u64 {
        (count * MONTH)
            .saturating_sub(self.credit)
            .div_ceil(self.policy.monthly_calls)
    }
    pub fn charge(&mut self, count: u64, now: Instant) -> u64 {
        self.refill(now);
        let ms = self.wait(count);
        if ms == 0 {
            self.credit -= count * MONTH;
            self.calls += count;
        } else {
            self.waits += 1;
            if self.waits.is_power_of_two() {
                self.log(ms);
            }
        }
        ms
    }
    pub fn tick(&mut self, base: u64) -> u64 {
        self.refill(Instant::now());
        let reserve = self.wait(3);
        self.slowed_ms = reserve.saturating_sub(base);
        if self.slowed_ms > 0 {
            self.log(reserve);
        }
        base.max(reserve)
    }
    fn log(&self, ms: u64) {
        eprintln!(
            "{} RPC budget remaining={} calls={} delay_ms={ms}",
            self.chain,
            self.credit / MONTH,
            self.calls
        );
    }
    pub fn metrics(&self) -> String {
        let mut out = String::new();
        for (name, value) in [
            ("tokens", self.credit / MONTH),
            ("calls_total", self.calls),
            ("waits_total", self.waits),
            ("tick_delay_ms", self.slowed_ms),
        ] {
            out.push_str(&format!(
                "indexer_rpc_{name}{{chain=\"{}\"}} {value}\n",
                self.chain
            ));
        }
        out
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn burst_and_fractional_refill_do_not_reset_between_ticks() {
        let p = Policy::default();
        let shared = Bucket::new("test".into(), p);
        let mut b = shared.lock().unwrap();
        let start = b.last;
        assert_eq!(b.charge(p.burst, start), 0);
        let wait = MONTH.div_ceil(p.monthly_calls);
        assert_eq!(b.charge(1, start), wait);
        assert_eq!(b.charge(1, start + Duration::from_millis(wait - 1)), 1);
        assert_eq!(b.charge(1, start + Duration::from_millis(wait)), 0);
        assert!(b.tick(1000) > 1000);
        assert!(b.metrics().contains("waits_total"));
    }
}
