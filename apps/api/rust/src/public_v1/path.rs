//! The pool a link names by the five parts of its path.
use std::{collections::HashMap, sync::Arc};

use axum::{
    extract::{Path, rejection::PathRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    REQUEST_LIMIT, ReadError, State, Store, address,
    document::is_public_id,
    http::{Policy, Problem, cached, cached_snapshot},
    input::Input,
    store::{Param, Statement, parse},
    unix_seconds,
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
const MARKET_VERSION: &str = "
SELECT p.pool_id, concat_ws('.', coalesce(ps.block_number, 0), coalesce(ps.revision, 0), coalesce(pd.block_number, 0),
  coalesce(pd.revision, 0), coalesce(bp.revision, 0), coalesce(qp.revision, 0)) AS version,
  CASE WHEN p.family = 'tick' AND p.pool_model <> 'account' THEN
    ROW(p.pool_id, p.xmin, ps.xmin, pd.xmin, c.xmin, bt.xmin, qt.xmin, bp.xmin, qp.xmin)::text END AS snapshot,
  coalesce(ps.revision, 0) <> 0 OR coalesce(pd.revision, 0) <> 0 AS versioned
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no AND ch.enabled
JOIN dex.deployments d ON d.deployment_id = p.deployment_id
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
LEFT JOIN market.pool_cards c ON c.pool_id = p.pool_id
LEFT JOIN asset.tokens bt ON bt.token_id = c.base_token_id
LEFT JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
WHERE ch.caip2 = $1::text AND pr.slug = $2::text AND v.slug = $3::text AND d.slug = $4::text
  AND p.pool_ref = $5::bytea AND p.status IN ('discovered', 'verified')";

#[derive(Deserialize)]
struct MarketVersion {
    pool_id: i64,
    version: String,
    snapshot: Option<String>,
    versioned: bool,
}

pub(super) type Parts = Result<Path<HashMap<String, String>>, PathRejection>;

/// The id the API made that a path names.
pub(super) fn public_id(path: Parts) -> Result<String, Problem> {
    let mut input = Input::path(given(path)?);
    let id = input.matching("id", is_public_id, "not a public id");
    input.finish()?;
    id.ok_or_else(|| Problem::invalid(Vec::new()))
}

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

/// Answers a public read of one pool, whose path is its whole input.
pub(super) async fn answer<F: Future<Output = Result<Value, ReadError>>>(
    state: State,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: &HeaderMap,
    policy: Policy,
    read: impl FnOnce(State, StoredPool) -> F,
) -> Response {
    let (path, input) = match PoolPath::parse(path) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let input = json!({ "path": input });
    let cache = Arc::clone(&state.cache);
    let build = async {
        let pool = path.find(&state.store).await?;
        read(state, pool).await
    };
    cached(&cache, headers, policy, &input, build).await
}

/// The path and the query of a request, and both as the input its answer is kept under.
pub(super) fn parsed<Q>(
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    query: Result<(Q, Value), Problem>,
) -> Result<(PoolPath, Q, Value), Problem> {
    match (PoolPath::parse(path), query) {
        (Ok((path, path_input)), Ok((query, query_input))) => {
            let input = json!({"path": path_input, "query": query_input});
            Ok((path, query, input))
        }
        (Err(first), Err(second)) => Err(first.and(second)),
        (Err(problem), _) | (_, Err(problem)) => Err(problem),
    }
}

/// `answer`, for an operation that also takes a query.
pub(super) async fn answer_query<Q, F: Future<Output = Result<Value, ReadError>>>(
    state: State,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    query: Result<(Q, Value), Problem>,
    headers: &HeaderMap,
    policy: Policy,
    read: impl FnOnce(State, StoredPool, Q) -> F,
) -> Response {
    let (path, query, input) = match parsed(path, query) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let cache = Arc::clone(&state.cache);
    let build = async {
        let pool = path.find(&state.store).await?;
        read(state, pool, query).await
    };
    cached(&cache, headers, policy, &input, build).await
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

    /// The five parts as a statement takes them; none for a key that is not an address of the chain.
    fn identity(&self) -> Option<Vec<Param>> {
        let reference = if self.slug == "solana" {
            address::account(&self.key)
        } else {
            address::evm(&self.key, &[20, 32])
        }?;
        Some(vec![
            self.chain.into(),
            self.protocol.as_str().into(),
            self.variant.as_str().into(),
            self.deployment.as_str().into(),
            Param::Bytes(Some(reference)),
        ])
    }

    /// The stored pool; a link that names none, or is not a valid identity, is a 404, never a guess.
    pub(super) async fn find(&self, store: &Store) -> Result<StoredPool, ReadError> {
        let missing = || Problem::not_found("No such pool");
        let params = self.identity().ok_or_else(missing)?;
        let [rows] = store.read([Statement::new(FIND, params)]).await?;
        Ok(parse(&rows)?.pop().ok_or_else(missing)?)
    }

    pub(super) async fn market<F: Future<Output = Result<Value, ReadError>>>(
        &self,
        state: &State,
        headers: &HeaderMap,
        policy: Policy,
        input: &Value,
        read: impl FnOnce(i64) -> F,
    ) -> Response {
        let lookup = async {
            let missing = || Problem::not_found("No such pool");
            let params = self.identity().ok_or_else(missing)?;
            let [rows] = state
                .store
                .read([Statement::new(MARKET_VERSION, params)])
                .await?;
            let row = parse::<MarketVersion>(&rows)?.pop().ok_or_else(missing)?;
            let epoch = unix_seconds()?.unsigned_abs() / policy.max_age;
            let version = if policy.operation == "quoteSwap" {
                format!("{}.{epoch}", row.version)
            } else {
                epoch.to_string()
            };
            Ok::<_, ReadError>((row.pool_id, version, row.snapshot, row.versioned))
        };
        let (id, version, snapshot, versioned) =
            match tokio::time::timeout(REQUEST_LIMIT, lookup).await {
                Ok(Ok(result)) => result,
                Ok(Err(error)) => return Problem::from(error).into_response(),
                Err(_) => return Problem::from(ReadError::Unavailable).into_response(),
            };
        cached_snapshot(
            &state.cache,
            headers,
            policy,
            input,
            &version,
            snapshot.as_deref().map(|key| (key, versioned)),
            read(id),
        )
        .await
    }
}
