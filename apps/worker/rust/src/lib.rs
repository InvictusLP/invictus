//! Native worker admission and transactional intake. Opt-in dispatch and SQL job runners.
#![forbid(unsafe_code)]

#[cfg(any(feature = "retained-outbox", test))]
mod outbox;

#[cfg(feature = "retained-outbox")]
pub use outbox::{Admitted, MAX_BYTES, Refusal, admit};

#[cfg(test)]
mod contracts;

#[cfg(feature = "postgres-intake")]
pub mod intake;

#[cfg(feature = "dispatch-executable")]
pub mod dispatch;
#[cfg(feature = "dispatch-executable")]
mod probes;
#[cfg(feature = "dispatch-executable")]
pub mod runner;

#[cfg(any(feature = "retained-outbox", test))]
pub mod history;
