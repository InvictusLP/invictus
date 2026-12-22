//! Liveness for the Rust Telegram service; not a readiness or webhook implementation.

use axum::{Router, http::StatusCode, routing::get};

/// Attach the existing unauthenticated, storage-independent process liveness probe.
pub fn with_liveness<S: Clone + Send + Sync + 'static>(router: Router<S>) -> Router<S> {
    router.route("/livez", get(|| async { StatusCode::OK }))
}

pub mod update;

pub mod command;

#[cfg(feature = "webhook-admission")]
pub mod admission;

#[cfg(feature = "webhook-admission")]
pub mod dispatch;

#[cfg(feature = "webhook-admission")]
pub mod outcome;

#[cfg(feature = "webhook-admission")]
pub mod delivery;
