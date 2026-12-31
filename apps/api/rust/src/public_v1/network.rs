use std::collections::HashMap;

use axum::{extract, http::HeaderMap, response::Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    ReadError, State, Store,
    http::{Policy, cached},
    measurement::{Freshness, Measured, bounded_text, decimal, nonnegative_integer, unavailable},
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getNetworkStatus",
    max_age: 2,
    stale: 10,
};

const MAX_RETURNED_CHAINS: usize = 32;
const MAX_RETURNED_RPCS: usize = 8;
const MAX_CHAIN_ROWS: i64 = 128;
const MAX_RPC_ROWS: i64 = 1024;

// Original queries: apps/api/src/procedures/market/network.ts:12–29 at e2fc5a8f.
// The extra row above each bound makes an oversized read an error, never a truncated answer.
const CHAINS: &str = "
SELECT c.caip2, t.symbol,
       p.price_usd::text AS price, p.state AS price_state, p.reason AS price_reason,
       extract(epoch FROM p.observed_at)::bigint AS price_at,
       h.swap_gas_usd::text AS gas, extract(epoch FROM h.updated_at)::bigint AS gas_at
FROM network.chains c
LEFT JOIN asset.tokens t ON t.chain_no = c.chain_no AND t.standard = 'native'
LEFT JOIN asset.prices p ON p.token_id = t.token_id
LEFT JOIN network.heads h ON h.chain_no = c.chain_no
WHERE c.enabled
ORDER BY c.chain_no
LIMIT $1::bigint";

const RPCS: &str = "
SELECT c.caip2, r.provider AS id, r.name, r.latency_ms, extract(epoch FROM r.checked_at)::bigint AS at
FROM network.rpc_health r
JOIN network.chains c USING (chain_no)
WHERE c.enabled
ORDER BY c.chain_no, r.latency_ms NULLS LAST, r.provider
LIMIT $1::bigint";

#[derive(Deserialize)]
struct ChainRow {
    caip2: String,
    symbol: Option<String>,
    price: Option<String>,
    price_state: Option<String>,
    price_reason: Option<String>,
    price_at: Option<i64>,
    gas: Option<String>,
    gas_at: Option<i64>,
}

#[derive(Deserialize)]
struct RpcRow {
    caip2: String,
    id: String,
    name: String,
    latency_ms: Option<i64>,
    at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Native {
    symbol: String,
    price_usd: Measured<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Chain {
    chain: &'static str,
    native: Native,
    gas_usd: Measured<String>,
    rpcs: Vec<Rpc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Rpc {
    id: String,
    name: String,
    latency_ms: Measured<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkStatus {
    chains: Vec<Chain>,
    as_of: u64,
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    headers: HeaderMap,
) -> Response {
    let read = read(
        &state.store,
        state.settings.now().network.stale_after_seconds,
    );
    cached(&state.cache, &headers, POLICY, &json!({}), read).await
}

async fn read(store: &Store, stale_after: u64) -> Result<NetworkStatus, ReadError> {
    let bound = |max: i64| vec![Param::Integer(max + 1)];
    let [chains, rpcs] = store
        .read([
            Statement::new(CHAINS, bound(MAX_CHAIN_ROWS)),
            Statement::new(RPCS, bound(MAX_RPC_ROWS)),
        ])
        .await?;
    let (chains, rpcs): (Vec<ChainRow>, Vec<RpcRow>) = (parse(&chains)?, parse(&rpcs)?);
    if chains.len() as i64 > MAX_CHAIN_ROWS || rpcs.len() as i64 > MAX_RPC_ROWS {
        return Err(ReadError::InvalidOutput);
    }
    project(&chains, &rpcs, unix_seconds()?, stale_after)
}

fn price(row: &ChainRow, fresh: Freshness) -> Result<Measured<String>, ReadError> {
    match (&row.price, row.price_at, row.price_state.as_deref()) {
        (None, _, _) | (_, None, _) => {
            unavailable(row.price_reason.as_deref().unwrap_or("no price yet"))
        }
        (Some(value), Some(at), Some("exact")) => fresh.seen(decimal(value)?, at, false),
        (Some(value), Some(at), Some("stale")) => fresh.seen(decimal(value)?, at, true),
        _ => unavailable("sources disagree"),
    }
}

/// Project the two ordered SQL row sets. Callers must preserve chain_no and RPC
/// latency ASC NULLS LAST/provider order from the original queries. O(chains + rpcs).
fn project(
    chains: &[ChainRow],
    rpcs: &[RpcRow],
    now: i64,
    stale_after: u64,
) -> Result<NetworkStatus, ReadError> {
    let fresh = Freshness::new(now, stale_after)?;
    let mut by_chain: HashMap<&str, Vec<&RpcRow>> = HashMap::new();
    for rpc in rpcs {
        let first = by_chain.entry(rpc.caip2.as_str()).or_default();
        if first.len() < MAX_RETURNED_RPCS {
            first.push(rpc);
        }
    }

    let mut visible = Vec::new();
    for row in chains {
        let Some(symbol) = &row.symbol else { continue };
        if visible.len() >= MAX_RETURNED_CHAINS {
            return Err(ReadError::InvalidOutput);
        }
        let chain = super::chain_slug(&row.caip2)?;
        bounded_text(symbol, 16)?;
        let native = Native {
            symbol: symbol.clone(),
            price_usd: price(row, fresh)?,
        };
        let gas_usd = match (&row.gas, row.gas_at) {
            (Some(value), Some(at)) => fresh.seen(decimal(value)?, at, false)?,
            _ => unavailable("not measured yet")?,
        };
        let rpcs = by_chain
            .get(row.caip2.as_str())
            .into_iter()
            .flatten()
            .map(|rpc| {
                bounded_text(&rpc.id, 32)?;
                bounded_text(&rpc.name, 32)?;
                let latency_ms = match rpc.latency_ms {
                    Some(ms) => fresh.seen(nonnegative_integer(ms)?, rpc.at, false)?,
                    None => unavailable("the last check failed")?,
                };
                Ok(Rpc {
                    id: rpc.id.clone(),
                    name: rpc.name.clone(),
                    latency_ms,
                })
            })
            .collect::<Result<_, ReadError>>()?;
        visible.push(Chain {
            chain,
            native,
            gas_usd,
            rpcs,
        });
    }
    Ok(NetworkStatus {
        chains: visible,
        as_of: fresh.now,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{json, to_value};

    use super::*;

    fn base() -> ChainRow {
        ChainRow {
            caip2: "eip155:8453".to_owned(),
            symbol: Some("ETH".to_owned()),
            price: Some("3500.2500".to_owned()),
            price_state: Some("exact".to_owned()),
            price_reason: None,
            price_at: Some(10_000),
            gas: Some("0.0000".to_owned()),
            gas_at: Some(10_000),
        }
    }

    #[test]
    fn network_uses_stored_precise_values_then_ages_them_without_relabeling() {
        let rpcs: Vec<_> = (0..11)
            .map(|i| RpcRow {
                caip2: "eip155:8453".to_owned(),
                id: format!("rpc-{i}"),
                name: "Label".to_owned(),
                latency_ms: Some(i),
                at: 10_000,
            })
            .collect();
        for (now, state) in [(10_120, "exact"), (10_121, "stale")] {
            let body = to_value(project(&[base()], &rpcs, now, 120).unwrap()).unwrap();
            assert_eq!(body["asOf"], now);
            let chain = &body["chains"][0];
            assert_eq!(chain["chain"], "base");
            assert_eq!(
                chain["native"]["priceUsd"],
                json!({"status":state,"value":"3500.2500","observedAt":10_000}),
            );
            assert_eq!(
                chain["gasUsd"],
                json!({"status":state,"value":"0.0000","observedAt":10_000}),
            );
            let providers = chain["rpcs"].as_array().unwrap();
            assert_eq!(providers.len(), 8);
            assert_eq!(providers[0]["id"], "rpc-0");
            assert_eq!(
                providers[0]["latencyMs"],
                json!({"status":state,"value":0,"observedAt":10_000}),
            );
            assert_eq!(providers[7]["id"], "rpc-7");
        }
    }

    #[test]
    fn network_preserves_missing_price_reason_and_refuses_unknown_chain() {
        let mut row = base();
        row.price = None;
        row.price_reason = Some("provider read failed".to_owned());
        let answer = to_value(project(&[row], &[], 10_000, 120).unwrap()).unwrap();
        assert_eq!(
            answer["chains"][0]["native"]["priceUsd"],
            json!({"status":"unavailable","reason":"provider read failed"})
        );
        let mut row = base();
        row.caip2 = "eip155:777777".to_owned();
        assert!(matches!(
            project(&[row], &[], 10_000, 120),
            Err(ReadError::UnknownChain)
        ));
    }
}
