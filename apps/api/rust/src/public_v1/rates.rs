use std::collections::HashSet;

use axum::{extract, response::Response};
use serde::Serialize;
use sqlx::PgPool;

use super::{
    ReadError, State, Store, answer,
    measurement::{Freshness, Measured, decimal},
    read_transaction, unix_seconds,
};

const MAX_RATES: usize = 32;
// Same source/ordering as the incumbent /v1/rates. Detect overflow rather than hiding rows.
const RATES: &str = "
SELECT currency, rate::text AS rate, extract(epoch FROM observed_at)::bigint AS at
FROM asset.fiat_rates
WHERE rate NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
ORDER BY currency
LIMIT $1";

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

pub(super) async fn handle(extract::State(state): extract::State<State>) -> Response {
    answer(
        read(&state.store, state.settings.fx),
        "Exchange rates unavailable",
    )
    .await
}

async fn read(store: &Store, stale_after: u64) -> Result<ExchangeRates, ReadError> {
    let rows = match store {
        Store::Sqlx(pool) => sqlx_rows(pool).await?,
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => pinned_rows(reader).await?,
    };
    project(rows, unix_seconds()?, stale_after)
}

async fn sqlx_rows(pool: &PgPool) -> Result<Vec<Row>, ReadError> {
    let mut tx = read_transaction(pool).await?;
    let rows = sqlx::query_as::<_, Row>(RATES)
        .bind((MAX_RATES + 1) as i64)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(rows)
}

#[cfg(feature = "public-runtime")]
async fn pinned_rows(reader: &super::runtime::Reader) -> Result<Vec<Row>, ReadError> {
    let mut client = reader.client.lock().await;
    let tx = reader.transaction(&mut client).await?;
    let rows = tx
        .query(RATES, &[&((MAX_RATES + 1) as i64)])
        .await?
        .into_iter()
        .map(|row| {
            Ok((
                row.try_get("currency")?,
                row.try_get("rate")?,
                row.try_get("at")?,
            ))
        })
        .collect::<Result<Vec<_>, tokio_postgres::Error>>()?;
    tx.commit().await?;
    Ok(rows)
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
