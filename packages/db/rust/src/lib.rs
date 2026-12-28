//! Parameterized queries on the caller's application-role connection.
//! Batch records use database column names, decimal strings, ISO timestamps
//! and PostgreSQL hex bytea strings. Bind them as a single JSONB array.
pub mod market;
