use std::collections::HashMap;

use axum::{extract, response::Response};
use serde::Serialize;
use sqlx::{PgPool, Row, postgres::PgRow};

use super::{
    ReadError, State, Store, answer,
    measurement::{Freshness, Measured, bounded_text, decimal, nonnegative_integer, unavailable},
    read_transaction, unix_seconds,
};

const MAX_RETURNED_CHAINS: usize = 32;
const MAX_RETURNED_RPCS: usize = 8;
const MAX_CHAIN_ROWS: i64 = 128;
const MAX_RPC_ROWS: i64 = 1024;

// Original queries: apps/api/src/procedures/market/network.ts:12–29 at e9702c86.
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
LIMIT $1";

const RPCS: &str = "
SELECT c.caip2, r.provider AS id, r.name, r.latency_ms, extract(epoch FROM r.checked_at)::bigint AS at
FROM network.rpc_health r
JOIN network.chains c USING (chain_no)
WHERE c.enabled
ORDER BY c.chain_no, r.latency_ms NULLS LAST, r.provider
LIMIT $1";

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

pub(super) async fn handle(extract::State(state): extract::State<State>) -> Response {
    answer(
        read(&state.store, state.settings.network),
        "Network data unavailable",
    )
    .await
}

async fn read(store: &Store, stale_after: u64) -> Result<NetworkStatus, ReadError> {
    let (chains, rpcs) = match store {
        Store::Sqlx(pool) => sqlx_snapshot(pool).await?,
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => pinned_snapshot(reader).await?,
    };
    if chains.len() > MAX_CHAIN_ROWS as usize || rpcs.len() > MAX_RPC_ROWS as usize {
        return Err(ReadError::InvalidOutput);
    }
    project(&chains, &rpcs, unix_seconds()?, stale_after)
}

async fn sqlx_snapshot(pool: &PgPool) -> Result<(Vec<ChainRow>, Vec<RpcRow>), ReadError> {
    let mut tx = read_transaction(pool).await?;
    let chains = sqlx::query(CHAINS)
        .bind(MAX_CHAIN_ROWS + 1)
        .try_map(chain_row)
        .fetch_all(&mut *tx)
        .await?;
    let rpcs = sqlx::query(RPCS)
        .bind(MAX_RPC_ROWS + 1)
        .try_map(rpc_row)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((chains, rpcs))
}

macro_rules! read_chain {
    ($row:expr) => {
        Ok(ChainRow {
            caip2: $row.try_get("caip2")?,
            symbol: $row.try_get("symbol")?,
            price: $row.try_get("price")?,
            price_state: $row.try_get("price_state")?,
            price_reason: $row.try_get("price_reason")?,
            price_at: $row.try_get("price_at")?,
            gas: $row.try_get("gas")?,
            gas_at: $row.try_get("gas_at")?,
        })
    };
}

macro_rules! read_rpc {
    ($row:expr) => {{
        let latency: Option<i32> = $row.try_get("latency_ms")?;
        Ok(RpcRow {
            caip2: $row.try_get("caip2")?,
            id: $row.try_get("id")?,
            name: $row.try_get("name")?,
            latency_ms: latency.map(i64::from),
            at: $row.try_get("at")?,
        })
    }};
}

fn chain_row(row: PgRow) -> Result<ChainRow, sqlx::Error> {
    read_chain!(row)
}

fn rpc_row(row: PgRow) -> Result<RpcRow, sqlx::Error> {
    read_rpc!(row)
}

#[cfg(feature = "public-runtime")]
async fn pinned_snapshot(
    reader: &super::runtime::Reader,
) -> Result<(Vec<ChainRow>, Vec<RpcRow>), ReadError> {
    let mut client = reader.client.lock().await;
    let tx = reader.transaction(&mut client).await?;
    let chains = tx
        .query(CHAINS, &[&(MAX_CHAIN_ROWS + 1)])
        .await?
        .into_iter()
        .map(|row| read_chain!(row))
        .collect::<Result<Vec<_>, tokio_postgres::Error>>()?;
    let rpcs = tx
        .query(RPCS, &[&(MAX_RPC_ROWS + 1)])
        .await?
        .into_iter()
        .map(|row| read_rpc!(row))
        .collect::<Result<Vec<_>, tokio_postgres::Error>>()?;
    tx.commit().await?;
    Ok((chains, rpcs))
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

fn slug(caip2: &str) -> Result<&'static str, ReadError> {
    super::CHAINS
        .iter()
        .find_map(|&(slug, id)| (id == caip2).then_some(slug))
        .ok_or(ReadError::UnknownChain)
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
        let chain = slug(&row.caip2)?;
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
