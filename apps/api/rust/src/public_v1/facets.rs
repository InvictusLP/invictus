use std::collections::BTreeMap;

use axum::{extract, response::Response};
use serde::{Deserialize, Serialize};

use super::{ReadError, State, Store, answer, read_transaction};

const READ: &str = include_str!("facets.sql");
const MAX_SAFE: u64 = 9_007_199_254_740_991;
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
pub(super) const PROTOCOLS: [&str; 7] = [
    "uniswap",
    "pancake",
    "aerodrome",
    "ramses",
    "meteora",
    "raydium",
    "metric",
];
const TAGS: [&str; 3] = ["new", "dynamic-fee", "rwa"];

struct Query {
    chain: Option<&'static str>,
    tab: &'static str,
}

fn parse_query(raw: Option<String>) -> Result<Query, ReadError> {
    let raw = raw.as_deref().unwrap_or_default();
    if raw.len() > 2_048 {
        return Err(ReadError::InvalidInput);
    }
    let mut chain = None;
    let mut tab = None;
    for (name, value) in url::form_urlencoded::parse(raw.as_bytes()) {
        match name.as_ref() {
            "chain" if chain.is_none() => {
                let chains = super::discover_chains(&value).ok_or(ReadError::InvalidInput)?;
                // Separate counters cannot witness one common generation across chains.
                if chains.len() > 1 {
                    return Err(ReadError::Unavailable);
                }
                chain = chains.first().copied();
            }
            "tab" if tab.is_none() && value == "all" => tab = Some("all"),
            "chain" | "tab" => return Err(ReadError::InvalidInput),
            _ => {} // The incumbent Zod pick strips unknown keys.
        }
    }
    Ok(Query {
        chain,
        tab: tab.unwrap_or("all"),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    total: u64,
    as_of: u64,
    facets: Option<Stored>,
    launchpads: Vec<Launchpad>,
}

#[derive(Deserialize)]
struct Stored {
    hooked: Option<u64>,
    #[serde(default)]
    protocols: BTreeMap<String, u64>,
    #[serde(default)]
    variants: BTreeMap<String, u64>,
    #[serde(default)]
    tags: BTreeMap<String, u64>,
    #[serde(default)]
    launchpads: BTreeMap<String, u64>,
}

#[derive(Deserialize)]
struct Launchpad {
    id: String,
    name: String,
}

#[derive(Debug, Serialize)]
struct Choice {
    id: String,
    count: u64,
}

#[derive(Debug, Serialize)]
struct NamedChoice {
    id: String,
    name: String,
    count: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Facets {
    protocols: Vec<Choice>,
    variants: Vec<Choice>,
    launchpads: Vec<NamedChoice>,
    tags: Vec<Choice>,
    hooked: u64,
    total: u64,
    as_of: u64,
}

fn known(map: &BTreeMap<String, u64>, keys: &[&str]) -> Vec<Choice> {
    keys.iter()
        .filter_map(|&id| {
            map.get(id).map(|&count| Choice {
                id: id.to_owned(),
                count,
            })
        })
        .collect()
}

fn project(snapshot: Snapshot) -> Result<Facets, ReadError> {
    let stored = snapshot.facets.ok_or(ReadError::InvalidOutput)?;
    let hooked = stored.hooked.ok_or(ReadError::Unavailable)?;
    if snapshot.total > MAX_SAFE
        || snapshot.as_of > MAX_SAFE
        || hooked > snapshot.total
        || stored.variants.len() > 64
        || snapshot.launchpads.len() > 64
        || [
            &stored.protocols,
            &stored.tags,
            &stored.variants,
            &stored.launchpads,
        ]
        .into_iter()
        .flat_map(|map| map.values())
        .any(|&count| count > snapshot.total)
        || stored
            .variants
            .keys()
            .any(|id| id.encode_utf16().count() > 32)
        || snapshot
            .launchpads
            .iter()
            .any(|l| l.name.encode_utf16().count() > 64)
    {
        return Err(ReadError::InvalidOutput);
    }
    // The same census cannot prove an empty directory for either list or facets.
    if snapshot.total == 0 {
        return Err(ReadError::Unavailable);
    }
    let protocols = known(&stored.protocols, &PROTOCOLS);
    let tags = known(&stored.tags, &TAGS);
    let variants = stored
        .variants
        .into_iter()
        .map(|(id, count)| Choice { id, count })
        .collect();
    let launchpads = snapshot
        .launchpads
        .into_iter()
        .filter_map(|l| {
            stored
                .launchpads
                .get(&l.id)
                .copied()
                .map(|count| NamedChoice {
                    id: l.id,
                    name: l.name,
                    count,
                })
        })
        .collect();
    Ok(Facets {
        protocols,
        variants,
        launchpads,
        tags,
        hooked,
        total: snapshot.total,
        as_of: snapshot.as_of,
    })
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    extract::RawQuery(raw): extract::RawQuery,
) -> Response {
    answer(
        async {
            let query = parse_query(raw)?;
            read(&state.store, query).await
        },
        "Pool filter counts unavailable",
    )
    .await
}

async fn read(store: &Store, query: Query) -> Result<Facets, ReadError> {
    let snapshot: Option<String> = match store {
        Store::Sqlx(pool) => {
            let mut tx = read_transaction(pool).await?;
            sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
            let snapshot = sqlx::query_scalar(READ)
                .bind(query.chain)
                .bind(query.tab)
                .fetch_optional(&mut *tx)
                .await?;
            tx.commit().await?;
            snapshot
        }
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => {
            let mut client = reader.client.lock().await;
            let tx = reader.transaction(&mut client).await?;
            tx.batch_execute(REFUSE_FILTERING).await?;
            let snapshot = tx
                .query_opt(READ, &[&query.chain, &query.tab])
                .await?
                .map(|row| row.try_get(0))
                .transpose()?;
            tx.commit().await?;
            snapshot
        }
    };
    let snapshot = snapshot.ok_or(ReadError::Unavailable)?;
    project(serde_json::from_str(&snapshot).map_err(|_| ReadError::InvalidOutput)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decoded(raw: &str) -> Result<Facets, ReadError> {
        project(serde_json::from_str(raw).map_err(|_| ReadError::InvalidOutput)?)
    }

    #[test]
    fn directory_zero_cannot_be_admitted_without_coverage() {
        let raw = r#"{"total":0,"asOf":10,"facets":{"hooked":0,"protocols":{"uniswap":0}},"launchpads":[]}"#;
        assert!(matches!(decoded(raw), Err(ReadError::Unavailable)));
    }

    #[test]
    fn preserves_explicit_zero_but_never_invents_a_missing_count() {
        let data = decoded(
            r#"{"total":5,"asOf":10,"facets":{"hooked":0,
            "protocols":{"uniswap":0,"alien":3},"tags":{"new":1}},"launchpads":[]}"#,
        )
        .unwrap();
        assert_eq!(data.hooked, 0);
        assert_eq!(data.protocols.len(), 1);
        assert_eq!(data.protocols[0].count, 0);
        assert!(data.variants.is_empty());
        assert_eq!(data.tags[0].id, "new");

        for (raw, expected) in [
            (
                r#"{"total":5,"asOf":10,"facets":{},"launchpads":[]}"#,
                ReadError::Unavailable,
            ),
            (
                r#"{"total":0,"asOf":10,"facets":null,"launchpads":[]}"#,
                ReadError::InvalidOutput,
            ),
            (
                r#"{"total":0,"asOf":10,"facets":{"hooked":1},"launchpads":[]}"#,
                ReadError::InvalidOutput,
            ),
            (
                r#"{"total":1,"asOf":10,"facets":{"hooked":0,"tags":{"new":-1}},"launchpads":[]}"#,
                ReadError::InvalidOutput,
            ),
        ] {
            assert_eq!(decoded(raw).unwrap_err(), expected);
        }
    }
}
