use std::collections::HashSet;

use axum::{
    extract,
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    ReadError, State, Store,
    http::{Policy, Problem, cached_as},
    measurement::{Freshness, Measured, decimal},
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getExchangeRates",
    max_age: 300,
    stale: 300,
};
/// The stored rates' revision: the worker writes a row with a new observation time, and a removed row changes the count.
const REVISION: &str = "
SELECT coalesce(extract(epoch FROM max(observed_at))::bigint, 0)::text AS latest, count(*)::text AS rows
FROM asset.fiat_rates";

const MAX_RATES: usize = 32;
// Same source/ordering as the incumbent /v1/rates. Detect overflow rather than hiding rows.
const RATES: &str = "
SELECT currency, rate::text AS rate, extract(epoch FROM observed_at)::bigint AS at
FROM asset.fiat_rates
WHERE rate NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
ORDER BY currency
LIMIT $1::bigint";

#[derive(Serialize)]
enum Base {
    #[serde(rename = "USD")]
    Usd,
}

#[derive(Serialize)]
struct ExchangeRates {
    base: Base,
    rates: Vec<Rate>,
    // The durable rows do not store provider attribution. A unit serializes to null.
    source: (),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Rate {
    currency: String,
    per_usd: Measured<String>,
}

type Row = (String, String, i64);

fn project(rows: Vec<Row>, now: i64, stale_after: u64) -> Result<ExchangeRates, ReadError> {
    if rows.len() > MAX_RATES {
        return Err(ReadError::InvalidOutput);
    }
    let fresh = Freshness::new(now, stale_after)?;
    let mut seen = HashSet::with_capacity(rows.len());
    for (currency, _, _) in &rows {
        if currency.len() != 3
            || !currency.bytes().all(|byte| byte.is_ascii_uppercase())
            || !seen.insert(currency.as_str())
        {
            return Err(ReadError::InvalidOutput);
        }
    }
    let rates = rows
        .into_iter()
        .map(|(currency, rate, at)| {
            let value = decimal(&rate)?;
            if value.starts_with('-') || !value.bytes().any(|byte| matches!(byte, b'1'..=b'9')) {
                return Err(ReadError::InvalidOutput);
            }
            Ok(Rate {
                currency,
                per_usd: fresh.seen(value, at, false)?,
            })
        })
        .collect::<Result<_, _>>()?;
    Ok(ExchangeRates {
        base: Base::Usd,
        rates,
        source: (),
    })
}

#[derive(Deserialize)]
struct Revision {
    latest: String,
    rows: String,
}

#[derive(Deserialize)]
struct Stored {
    currency: String,
    rate: String,
    at: i64,
}

/// The revision tells a rate changed; the epoch tells a rate aged past the stale bound.
async fn version(store: &Store) -> Result<String, ReadError> {
    let [rows] = store.read([Statement::new(REVISION, Vec::new())]).await?;
    let Revision { latest, rows } = parse(&rows)?.pop().ok_or(ReadError::InvalidOutput)?;
    let epoch = unix_seconds()?.unsigned_abs() / POLICY.max_age;
    Ok(format!("{latest}.{rows}.{epoch}"))
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    headers: HeaderMap,
) -> Response {
    let version = match tokio::time::timeout(super::REQUEST_LIMIT, version(&state.store)).await {
        Ok(Ok(version)) => version,
        Ok(Err(error)) => return Problem::from(error).into_response(),
        Err(_) => return Problem::from(ReadError::Unavailable).into_response(),
    };
    let stale_after = state.settings.now().market.rates_stale_after_seconds;
    let read = read(&state.store, stale_after);
    cached_as(&state.cache, &headers, POLICY, &json!({}), &version, read).await
}

async fn read(store: &Store, stale_after: u64) -> Result<ExchangeRates, ReadError> {
    let limit = vec![Param::Integer((MAX_RATES + 1) as i64)];
    let [rows] = store.read([Statement::new(RATES, limit)]).await?;
    let rows = parse::<Stored>(&rows)?
        .into_iter()
        .map(|Stored { currency, rate, at }| (currency, rate, at))
        .collect();
    project(rows, unix_seconds()?, stale_after)
}

#[cfg(test)]
mod tests {
    use serde_json::{json, to_value};

    use super::*;

    #[test]
    fn rates_keep_scale_source_null_and_exact_bound() {
        let rows = || vec![("EUR".to_owned(), "0.9200".to_owned(), 10_000)];
        for (now, state) in [(17_200, "exact"), (17_201, "stale")] {
            let body = to_value(project(rows(), now, 7_200).unwrap()).unwrap();
            assert_eq!(
                body,
                json!({"base":"USD","source":null,"rates":[{
                    "currency":"EUR","perUsd":{"status":state,"value":"0.9200","observedAt":10_000}
                }]})
            );
        }
    }

    #[test]
    fn rates_reject_duplicate_nonpositive_and_oversized_storage() {
        for rows in [
            vec![("EUR".to_owned(), "0.0000".to_owned(), 10_000)],
            vec![("EUR".to_owned(), "0.9200".to_owned(), 10_000); 2],
            vec![("EUR".to_owned(), "0.9200".to_owned(), 10_000); MAX_RATES + 1],
        ] {
            assert!(matches!(
                project(rows, 10_000, 120),
                Err(ReadError::InvalidOutput)
            ));
        }
    }
}
