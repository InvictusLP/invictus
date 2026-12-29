//! `GET /v1/pools/facets`: what each filter can be set to, from the counts the worker stored.
use std::collections::BTreeMap;

use axum::{
    extract::{RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    http::{Policy, Problem, cached},
    input::Input,
    measurement::{bounded_text, nonnegative_integer},
    store::{Param, Statement, parse},
};

pub(super) const PROTOCOLS: [&str; 7] = [
    "uniswap",
    "pancake",
    "aerodrome",
    "ramses",
    "meteora",
    "raydium",
    "metric",
];
pub(super) const TAGS: [&str; 3] = ["new", "dynamic-fee", "rwa"];
const POLICY: Policy = Policy {
    operation: "getPoolFacets",
    max_age: 5,
    stale: 30,
};
const COUNTS: &str = "
SELECT d.total, d.facets, extract(epoch FROM d.as_of)::bigint AS as_of
FROM market.directory_counts d
LEFT JOIN network.chains c USING (chain_no)
WHERE d.tab = 'all' AND c.caip2 IS NOT DISTINCT FROM $1::text";
const LAUNCHPADS: &str = "SELECT slug, name FROM asset.launchpads";

/// The stored counts of one chain, or of every chain.
pub(super) fn counts(chain: Option<&str>) -> Statement {
    Statement::new(COUNTS, vec![Param::Text(chain.map(str::to_owned))])
}

#[derive(Deserialize)]
pub(super) struct Counts {
    pub(super) total: u64,
    facets: Value,
    as_of: i64,
}

#[derive(Deserialize)]
struct Launchpad {
    slug: String,
    name: String,
}

/// The whole counts of a slug-to-count map; anything else stored in it is no count.
fn tally(facets: &Value, name: &str) -> BTreeMap<String, u64> {
    facets[name]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(slug, count)| Some((slug.clone(), count.as_u64()?)))
        .collect()
}

fn choices(ids: &[&str], counts: &BTreeMap<String, u64>) -> Vec<Value> {
    ids.iter()
        .filter_map(|id| Some(json!({"id": id, "count": counts.get(*id)?})))
        .collect()
}

/// The stored counts in the contract's shape; a slug the registry does not know is left out.
fn project(counts: Option<&Counts>, launchpads: &[Launchpad]) -> Result<Value, ReadError> {
    let missing = |title| Problem::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", title);
    let counts =
        counts.ok_or_else(|| missing("No counts are stored for this chain and tab yet"))?;
    let facets = &counts.facets;
    // A count the worker has not stored is absent, never zero: the answer waits for a complete row.
    let hooked = facets["hooked"]
        .as_u64()
        .ok_or_else(|| missing("The counts are not complete yet"))?;
    let variants = tally(facets, "variants");
    let launched = tally(facets, "launchpads");
    let launchpads: Vec<Value> = launchpads
        .iter()
        .filter_map(|Launchpad { slug, name }| {
            Some(json!({"id": slug, "name": name, "count": launched.get(slug)?}))
        })
        .collect();
    if variants.len() > 64 || launchpads.len() > 64 {
        return Err(ReadError::InvalidOutput);
    }
    // The order the stored object has its keys in: shorter first, then by their text.
    let mut variants: Vec<(String, u64)> = variants.into_iter().collect();
    variants.sort_by(|(a, _), (b, _)| (a.len(), a).cmp(&(b.len(), b)));
    for (id, _) in &variants {
        bounded_text(id, 32)?;
    }
    Ok(json!({
        "protocols": choices(&PROTOCOLS, &tally(facets, "protocols")),
        "variants": variants
            .iter()
            .map(|(id, count)| json!({"id": id, "count": count}))
            .collect::<Vec<_>>(),
        "launchpads": launchpads,
        "tags": choices(&TAGS, &tally(facets, "tags")),
        "hooked": hooked,
        "total": counts.total,
        "asOf": nonnegative_integer(counts.as_of)?,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let parsed = Input::query(raw.as_deref()).and_then(|mut input| {
        input.choice("tab", &["all"], Some("all"));
        let chain = input.some_chain();
        Ok((chain, input.finish()?))
    });
    let (chain, input) = match parsed {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let input = json!({ "query": input });
    cached(&state.cache, &headers, POLICY, &input, async {
        let [stored, launchpads] = state
            .store
            .read([counts(chain), Statement::new(LAUNCHPADS, Vec::new())])
            .await?;
        project(parse(&stored)?.first(), &parse::<Launchpad>(&launchpads)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_count_that_is_not_stored_is_absent_and_an_incomplete_row_waits() {
        let stored = |facets: Value| Counts {
            total: 3,
            facets,
            as_of: 10,
        };
        let row = stored(json!({
            "protocols": {"uniswap": 2, "unknown": 9, "metric": "x"},
            "launchpads": {"pump": 1},
            "hooked": 0,
        }));
        let pump = Launchpad {
            slug: "pump".to_owned(),
            name: "Pump".to_owned(),
        };
        assert_eq!(
            project(Some(&row), &[pump]),
            Ok(json!({
                "protocols": [{"id": "uniswap", "count": 2}],
                "variants": [],
                "launchpads": [{"id": "pump", "name": "Pump", "count": 1}],
                "tags": [],
                "hooked": 0,
                "total": 3,
                "asOf": 10,
            }))
        );
        assert!(matches!(
            project(Some(&stored(json!({}))), &[]),
            Err(ReadError::Refused(_))
        ));
        assert!(matches!(project(None, &[]), Err(ReadError::Refused(_))));
    }
}
