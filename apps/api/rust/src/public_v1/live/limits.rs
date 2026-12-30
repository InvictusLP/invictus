use super::*;
use crate::public_v1::settings::Setting;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Limits {
    pub max_sockets_per_caller: usize,
    pub max_sockets: usize,
    pub max_life_ms: u64,
    pub tick_ms: u64,
    pub usd_places: usize,
    pub hidden_every_ticks: u64,
    pub ping_interval_ms: u64,
    pub max_frames_per_second: u64,
    pub max_frame_bytes: usize,
    pub slow: Slow,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Slow {
    pub hard_bytes: usize,
    pub soft_bytes: usize,
    pub soft_ms: u64,
}
impl Setting for Limits {
    const KEY: &'static str = "api.live";
    fn optional() -> Value {
        json!({"usdPlaces":18})
    }
    fn defaults() -> Value {
        json!({"maxSocketsPerCaller":8,"maxSockets":10000,"maxLifeMs":3600000,"tickMs":100,"hiddenEveryTicks":10,"pingIntervalMs":30000,"maxFramesPerSecond":20,"maxFrameBytes":4096,"slow":{"hardBytes":4194304,"softBytes":1048576,"softMs":5000}})
    }
    fn is_valid(&self) -> bool {
        (1..=100).contains(&self.max_sockets_per_caller)
            && self.usd_places <= 30
            && (1..=1_000_000).contains(&self.max_sockets)
            && (60_000..=2_147_483_647).contains(&self.max_life_ms)
            && (10..=5000).contains(&self.tick_ms)
            && (1..=1000).contains(&self.hidden_every_ticks)
            && (100..=60000).contains(&self.ping_interval_ms)
            && (1..=1000).contains(&self.max_frames_per_second)
            && (256..=65536).contains(&self.max_frame_bytes)
            && (1024..=self.slow.hard_bytes).contains(&self.slow.soft_bytes)
            && self.slow.hard_bytes <= 16 << 20
            && (100..=60_000).contains(&self.slow.soft_ms)
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Attention {
    pub heartbeat_ms: u64,
    pub hold_ms: u64,
}
impl Setting for Attention {
    const KEY: &'static str = "api.attention";
    fn defaults() -> Value {
        json!({"heartbeatMs":20000,"holdMs":60000})
    }
    fn is_valid(&self) -> bool {
        (1000..=300_000).contains(&self.heartbeat_ms)
            && (2000..=3_600_000).contains(&self.hold_ms)
            && self.hold_ms > self.heartbeat_ms
    }
}
