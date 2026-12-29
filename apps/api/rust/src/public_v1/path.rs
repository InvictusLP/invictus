//! The pool a link names by the five parts of its path.
use std::collections::HashMap;

use axum::extract::{Path, rejection::PathRejection};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::Value;

use super::{
    ReadError, Store, address,
    http::Problem,
    input::Input,
    store::{Param, Statement, parse},
};

const FIND: &str = "
SELECT p.pool_id, extract(epoch FROM p.created_on_chain_at)::bigint AS created_at
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
WHERE ch.caip2 = $1::text AND pr.slug = $2::text AND v.slug = $3::text AND d.slug = $4::text
  AND p.pool_ref = $5::bytea AND p.status IN ('discovered', 'verified')";

/// The decoded parts of a path; one that is not valid text is a request the contract does not know.
pub(super) fn given(
    path: Result<Path<HashMap<String, String>>, PathRejection>,
) -> Result<HashMap<String, String>, Problem> {
    path.map(|Path(parts)| parts).map_err(|_| {
        Problem::new(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Invalid request",
        )
    })
}

pub(super) struct PoolPath {
    slug: &'static str,
    chain: &'static str,
    protocol: String,
    variant: String,
    deployment: String,
    key: String,
}

/// A pool the stored tables hold, and when it was created on chain (Unix seconds) if that is known.
#[derive(Deserialize)]
pub(super) struct StoredPool {
    pub(super) pool_id: i64,
    pub(super) created_at: Option<i64>,
}

impl PoolPath {
    pub(super) fn parse(
        path: Result<Path<HashMap<String, String>>, PathRejection>,
    ) -> Result<(Self, Value), Problem> {
        let mut input = Input::path(given(path)?);
        let chain = input.chain();
        let mut part = |name, max| input.text(name, 1, max, None).unwrap_or_default();
        let protocol = part("protocol", 32);
        let variant = part("variant", 32);
        let deployment = part("deployment", 64);
        let key = part("poolKey", 96);
        let parsed = input.finish()?;
        let (slug, chain) = chain.ok_or_else(|| Problem::invalid(Vec::new()))?;
        Ok((
            Self {
                slug,
                chain,
                protocol,
                variant,
                deployment,
                key,
            },
            parsed,
        ))
    }

    /// The stored pool; a link that names none, or is not a valid identity, is a 404, never a guess.
    pub(super) async fn find(&self, store: &Store) -> Result<StoredPool, ReadError> {
        let missing = || Problem::not_found("No such pool");
        let reference = if self.slug == "solana" {
            address::account(&self.key)
        } else {
            address::evm(&self.key, &[20, 32])
        }
        .ok_or_else(missing)?;
        let params = vec![
            self.chain.into(),
            self.protocol.as_str().into(),
            self.variant.as_str().into(),
            self.deployment.as_str().into(),
            Param::Bytes(Some(reference)),
        ];
        let [rows] = store.read([Statement::new(FIND, params)]).await?;
        Ok(parse(&rows)?.pop().ok_or_else(missing)?)
    }
}
