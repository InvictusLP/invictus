use serde::Serialize;
mod supervise;
pub use supervise::{Limits, Supervisor};
#[derive(Clone, Copy, Debug, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Feed {
    Fresh,
    #[default]
    Stale,
}
#[derive(Clone, Copy, Debug, Serialize, Default, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Phase {
    #[default]
    Booting,
    CatchingUp,
    Live,
    Polled,
    Halted {
        reason: Halt,
    },
    Draining,
}
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Halt {
    HeadStopped,
    ForkTooDeep,
    CrashLoop,
}
#[derive(Clone, Copy, Debug, Serialize, Default, PartialEq, Eq)]
pub struct State {
    #[serde(flatten)]
    pub phase: Phase,
    pub feed: Feed,
}
pub enum Signal {
    Loaded,
    Lag(u64),
    Feed(Feed),
    Halt(Halt),
    HeadMoved,
    LeaseLost,
    Shutdown,
}
impl State {
    pub fn apply(&mut self, signal: Signal, max_span: u64) {
        use Phase::*;
        if self.phase == Draining {
            return;
        }
        let running = |f| if f == Feed::Fresh { Live } else { Polled };
        self.phase = match signal {
            Signal::LeaseLost | Signal::Shutdown => Draining,
            Signal::Halt(reason) => Halted { reason },
            Signal::Feed(f) => {
                self.feed = f;
                if matches!(self.phase, Live | Polled) {
                    running(f)
                } else {
                    self.phase
                }
            }
            Signal::Loaded if self.phase == Booting => CatchingUp,
            Signal::HeadMoved if matches!(self.phase, Halted { .. }) => CatchingUp,
            Signal::Lag(n) if self.phase == CatchingUp && n < max_span => running(self.feed),
            Signal::Lag(n)
                if matches!(self.phase, Live | Polled) && n > max_span.saturating_mul(2) =>
            {
                CatchingUp
            }
            _ => self.phase,
        };
    }
}
