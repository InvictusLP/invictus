//! Native API domain boundaries. Optional routers do not start listeners or open databases.
#[cfg(feature = "public-v1")]
mod access_token;

#[cfg(feature = "public-v1")]
pub mod public_v1;
#[cfg(feature = "public-v1")]
pub use public_v1::internal;
