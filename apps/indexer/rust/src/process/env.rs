use crate::{evm, rpc::Operator};
use serde::Deserialize;
use std::{num::NonZeroU64, time::Duration};

#[derive(Deserialize, Clone)]
pub struct Evm {
    pub ms: NonZeroU64,
    pub max: NonZeroU64,
    pub bound: NonZeroU64,
    pub lag: u64,
}
/// The coin that pays fees. Arc's is USDC with 18 decimals, unlike the 6 of its ERC-20 interface:
/// https://docs.arc.network/arc/references/contract-addresses
#[derive(Deserialize, Clone)]
pub struct Gas {
    pub symbol: String,
    pub name: String,
    pub decimals: i16,
}
#[derive(Deserialize, Clone)]
pub struct Chain {
    pub id: String,
    pub slug: String,
    pub gas: Gas,
    pub evm: Option<Evm>,
}
#[derive(Clone)]
pub struct Route {
    pub chain: Chain,
    pub live: Vec<Operator>,
    pub audit: Vec<Operator>,
}
pub struct Env {
    pub db: sqlx::postgres::PgConnectOptions,
    pub name: String,
    pub address: (String, u16),
    pub timeout: Duration,
    pub routes: Vec<Route>,
}
fn url(s: &str, schemes: &[&str]) -> bool {
    let Some((scheme, tail)) = s.split_once("://") else {
        return false;
    };
    schemes.contains(&scheme)
        && !tail
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default()
            .is_empty()
        && !s.chars().any(char::is_whitespace)
}
pub(super) fn database(
    get: &impl Fn(&str) -> Option<String>,
) -> Result<sqlx::postgres::PgConnectOptions, &'static str> {
    get("DATABASE_URL")
        .filter(|s| url(s, &["postgres", "postgresql"]))
        .and_then(|s| s.parse().ok())
        .ok_or("invalid DATABASE_URL")
}

pub(super) fn chains() -> Result<Vec<Chain>, &'static str> {
    include_str!("chains.txt")
        .lines()
        .map(serde_json::from_str::<Chain>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "invalid chain registry")
}
impl Env {
    pub fn load(get: impl Fn(&str) -> Option<String>) -> Result<Self, &'static str> {
        let name = get("INVICTUS_ENV")
            .filter(|v| matches!(v.as_str(), "local" | "staging" | "production"))
            .ok_or("invalid INVICTUS_ENV")?;
        let host = get("HEALTH_HOST").unwrap_or_else(|| "0.0.0.0".into());
        if host.is_empty() {
            return Err("invalid HEALTH_HOST");
        }
        let port = get("HEALTH_PORT")
            .unwrap_or_else(|| "8081".into())
            .parse()
            .ok()
            .filter(|p| *p != 0)
            .ok_or("invalid HEALTH_PORT")?;
        let ms = get("HEALTH_TIMEOUT_MS")
            .unwrap_or_else(|| "2000".into())
            .parse()
            .ok()
            .filter(|ms| (100..=30000).contains(ms))
            .ok_or("invalid HEALTH_TIMEOUT_MS")?;
        if get("OTEL_EXPORTER_OTLP_ENDPOINT").is_some_and(|s| !url(&s, &["http", "https"])) {
            return Err("invalid OTEL_EXPORTER_OTLP_ENDPOINT");
        }
        if get("CACHE_REDIS_URL").is_some_and(|s| !url(&s, &["redis", "rediss"])) {
            return Err("invalid CACHE_REDIS_URL");
        }
        let db = database(&get)?;
        let chains = chains()?;
        let named = get("INDEXER_CHAINS");
        let ids = named
            .as_deref()
            .map(|s| s.split(',').map(str::trim).collect::<Vec<_>>());
        if named.as_ref().is_some_and(|s| s.len() > 1024)
            || ids.as_ref().is_some_and(|ids| {
                ids.len() > 16 || ids.iter().any(|id| !chains.iter().any(|c| c.id == *id))
            })
        {
            return Err("invalid INDEXER_CHAINS");
        }
        let mut routes = vec![];
        for chain in chains {
            if chain.evm.is_some() {
                evm::plan(&chain.id).map_err(|_| "invalid deployment reference")?;
            }
            let mut live = vec![];
            let mut audit = vec![];
            for tier in ["PRIMARY", "SECONDARY", "FREE", "OFFICIAL"] {
                if let Some(value) = get(&format!("RPC_{}_{tier}", chain.slug)) {
                    let node = Operator::new(
                        format!("{}-{tier}", chain.slug).to_ascii_lowercase(),
                        value,
                    )?;
                    if chain.evm.is_some() && tier == "SECONDARY" && !live.is_empty() {
                        audit.push(node);
                    } else {
                        live.push(node)
                    }
                }
            }
            if !ids
                .as_ref()
                .map_or(chain.evm.is_some(), |ids| ids.contains(&chain.id.as_str()))
            {
                continue;
            }
            if live.is_empty() {
                return Err("missing RPC endpoint");
            }
            if audit.iter().any(|a| live.iter().any(|l| a.same_host(l))) {
                return Err("audit RPC must have an independent host");
            }
            if chain.evm.is_some() && audit.is_empty() {
                eprintln!(
                    "{} has no independent paid operator, audits will remain pending",
                    chain.slug
                );
            }
            routes.push(Route { chain, live, audit });
        }
        if routes.is_empty() {
            return Err("no chains selected");
        }
        Ok(Self {
            db,
            name,
            address: (host, port),
            timeout: Duration::from_millis(ms),
            routes,
        })
    }
}

#[test]
fn startup_checks_every_reference_and_separates_operators() {
    let load = |ids: &str, peer: &str| {
        Env::load(|key| {
            Some(
                match key {
                    "INVICTUS_ENV" => "local",
                    "DATABASE_URL" => "postgres://localhost/indexer",
                    "INDEXER_CHAINS" => ids,
                    "RPC_ETHEREUM_PRIMARY" => "https://first.invalid/a",
                    "RPC_ETHEREUM_SECONDARY" => peer,
                    "RPC_ETHEREUM_FREE" => "https://other.invalid",
                    _ => return None,
                }
                .to_string(),
            )
        })
    };
    assert!(load("eip155:1,eip155:2", "https://peer.invalid").is_err());
    assert!(load("eip155:1", "https://FIRST.invalid:443/b").is_err());
    assert!(load("eip155:1", "http://peer.invalid").is_err());
    let env = load("eip155:1,eip155:1", "https://peer.invalid").unwrap();
    assert_eq!(
        (
            env.routes.len(),
            env.routes[0].live.len(),
            env.routes[0].audit.len()
        ),
        (1, 2, 1)
    );
    assert_eq!(env.address.1, 8081);
}
