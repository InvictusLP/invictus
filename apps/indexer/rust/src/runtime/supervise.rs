//! Restart policy for a single chain, driven by the caller's clock and RNG.
use serde::Deserialize;
use std::collections::VecDeque;
#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Limits {
    pub backoff_min_ms: u32,
    pub backoff_max_ms: u32,
    pub backoff_factor: u32,
    pub healthy_ms: u64,
    pub crash_limit: usize,
    pub crash_window_ms: u64,
    pub drain_timeout_ms: u64,
    pub lease_ttl_ms: u32,
    pub lease_renew_ms: u32,
    pub lease_stop_ms: u32,
}
impl Limits {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !(100..=60000).contains(&self.backoff_min_ms)
            || !(1000..=3600000).contains(&self.backoff_max_ms)
            || self.backoff_min_ms > self.backoff_max_ms
            || !(2..=10).contains(&self.backoff_factor)
            || !(1000..=86400000).contains(&self.healthy_ms)
            || !(2..=100).contains(&self.crash_limit)
            || !(1000..=86400000).contains(&self.crash_window_ms)
            || !(1000..=300000).contains(&self.drain_timeout_ms)
            || !(3000..=300000).contains(&self.lease_ttl_ms)
            || !(1000..=100000).contains(&self.lease_renew_ms)
            || !(2000..=200000).contains(&self.lease_stop_ms)
            || self.lease_renew_ms >= self.lease_stop_ms
            || self.lease_stop_ms >= self.lease_ttl_ms
        {
            return Err("invalid runtime settings");
        }
        Ok(())
    }
}
#[derive(Default)]
pub struct Supervisor {
    crashes: VecDeque<u64>,
    previous: Option<u32>,
}
impl Supervisor {
    /// None halts a crash loop. The jitter draw is uniform on [0,1).
    pub fn crash(
        &mut self,
        limits: &Limits,
        start: u64,
        now: u64,
        random: impl FnOnce() -> f64,
    ) -> Result<Option<u32>, &'static str> {
        limits.validate()?;
        let elapsed = now.checked_sub(start).ok_or("clock moved backwards")?;
        if self.crashes.back().is_some_and(|&t| t > start) {
            return Err("clock moved backwards");
        }
        if elapsed >= limits.healthy_ms {
            self.previous = None;
            self.crashes.clear();
        }
        self.crashes.push_back(now);
        while self.crashes.len() > limits.crash_limit {
            self.crashes.pop_front();
        }
        if self.crashes.len() == limits.crash_limit
            && now - self.crashes[0] <= limits.crash_window_ms
        {
            return Ok(None);
        }
        let min = limits.backoff_min_ms;
        let upper = min.max(self.previous.unwrap_or(min) * limits.backoff_factor);
        let draw = random();
        if !(0.0..1.0).contains(&draw) {
            return Err("invalid random draw");
        }
        let wait = (f64::from(min) + draw * f64::from(upper - min)).floor() as u32;
        self.previous = Some(wait.min(limits.backoff_max_ms));
        Ok(self.previous)
    }
}
#[test]
fn restarts() {
    let data: serde_json::Value =
        serde_json::from_str(include_str!("../../tests/fixtures/restarts.json")).unwrap();
    let limits: Limits = serde_json::from_value(data["settings"].clone()).unwrap();
    for row in data["rows"].as_array().unwrap() {
        let mut supervisor = Supervisor::default();
        let mut now = 0;
        let mut waits = vec![];
        for duration in row["durations"].as_array().unwrap() {
            let end = now + duration.as_u64().unwrap();
            let wait = supervisor
                .crash(&limits, now, end, || row["draw"].as_f64().unwrap())
                .unwrap();
            waits.push(wait);
            let Some(ms) = wait else { break };
            now = end + u64::from(ms);
        }
        assert_eq!(serde_json::json!(waits), row["waits"]);
        assert_eq!(waits.last() == Some(&None), row["result"] == "halted");
    }
    let mut invalid = limits;
    invalid.lease_stop_ms = limits.lease_ttl_ms;
    assert!(invalid.validate().is_err());
}
