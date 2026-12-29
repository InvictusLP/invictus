//! Native API domain boundaries. Optional routers do not start listeners or open databases.
#[cfg(any(feature = "public-v1", feature = "sign-in-staging"))]
mod access_token;
pub mod admission;

#[cfg(feature = "postgres-adapter")]
pub mod postgres_admission;

#[cfg(feature = "public-v1")]
pub mod public_v1;
#[cfg(feature = "public-v1")]
pub use public_v1::internal;
