//! A bounded page of changed pools. The indexer reads no more than
//! batch * (max_swaps + 1) trades and writes at most six rows per pool.
use super::*;
use invictus_data::windows::{FRAMES, Swap, sums};
use invictus_protocols::Int;
use sqlx::postgres::PgRow;

pub(super) async fn limit(db: &mut PgConnection, key: &str) -> Result<Value> {
    let raw: Option<String> =
        sqlx::query_scalar("SELECT value::text FROM system.settings WHERE key=$1")
            .bind(key)
            .fetch_optional(db)
            .await?;
    raw.map_or(Ok(Value::Null), |s| {
        serde_json::from_str(&s).map_err(|_| "invalid market settings".into())
    })
}

fn change(last: &(Int, Int), prior: &(Int, Int)) -> Option<String> {
    let close = &last.0 * &prior.1;
    let open = &prior.0 * &last.1;
    if open <= Int::ZERO {
        return None;
    }
    // Signed percent, truncated towards zero to 18 places.
    let units = (close - &open) * Int::from(10).pow(20) / open;
    Some(format!("{units}e-18"))
}

// At (end-width, end] a trade leaves exactly at trade+width. A quiet
// interval changes only then, or when it first gains complete coverage.
fn next_boundary(end: i64, start: i64, times: impl Iterator<Item = i64>) -> Option<i64> {
    times
        .chain([start])
        .flat_map(|at| {
            FRAMES.into_iter().flat_map(move |(_, seconds)| {
                [1000, 2000].map(move |factor| at.saturating_add(seconds * factor))
            })
        })
        .filter(|at| *at > end)
        .min()
}

fn derive(rows: &[PgRow], cap: usize, output: &mut Vec<Value>) -> Result<Option<i64>> {
    let first = &rows[0];
    let id: i64 = first.try_get("pool_id")?;
    let end: Option<i64> = first.try_get("end_ms")?;
    let from: Option<i64> = first.try_get("start_ms")?;
    let mut swaps = Vec::new();
    let mut prices = vec![];
    let overflow = rows.len() > cap;
    if !overflow {
        for row in rows {
            let Some(ms) = row.try_get::<Option<i64>, _>("ms")? else {
                continue;
            };
            let units = |key: &str| -> Result<Option<Int>> {
                row.try_get::<Option<String>, _>(key)?
                    .map(|v| v.parse().map_err(|_| "invalid trade amount".into()))
                    .transpose()
            };
            let pair = units("quote")?.zip(units("base")?);
            let amount = if pair.is_some() {
                units("amount")?
            } else {
                None
            };
            prices.push(pair);
            swaps.push(Swap {
                ms,
                buy: row.try_get("buy")?,
                amount,
                input: units("input")?,
                fee_ppb: row
                    .try_get::<Option<i64>, _>("fee")?
                    .and_then(|n| n.try_into().ok()),
            });
        }
    }
    let aggregate = sums(
        end.unwrap_or_default(),
        if overflow {
            i64::MAX
        } else {
            from.unwrap_or(i64::MAX)
        },
        &swaps,
    );
    for ((frame, seconds), [now, before]) in FRAMES.into_iter().zip(aggregate) {
        let dollars = |v: Option<&Int>, scale: i16| v.map(|n| format!("{n}e-{scale}"));
        let gap = if overflow {
            Some("trade limit exceeded")
        } else if now.is_none() {
            Some("incomplete swap coverage")
        } else {
            None
        };
        let pct = now.as_ref().and_then(|n| {
            if n.swaps == 0 {
                return None;
            }
            change(prices.first()?.as_ref()?, prices.get(n.swaps)?.as_ref()?)
        });
        output.push(
            json!({"pool_id":id,"frame":frame,"seconds":seconds,"ms":end,"gap":gap,
            "swaps":now.as_ref().map(|v|v.swaps),"buys":now.as_ref().map(|v|v.buys),
            "change":pct,"previous":before.is_some(),
            "prior_swaps":before.as_ref().map(|v|v.swaps),"prior_buys":before.as_ref().map(|v|v.buys),
            "volume":dollars(now.as_ref().and_then(|v|v.volume.as_ref()),72),
            "fees":dollars(now.as_ref().and_then(|v|v.fees.as_ref()),81),
            "prior_volume":dollars(before.as_ref().and_then(|v|v.volume.as_ref()),72),
            "prior_fees":dollars(before.as_ref().and_then(|v|v.fees.as_ref()),81)}),
        );
    }
    // Solana follows its own finalized signature cursor, never another pool's time.
    if !first.try_get::<bool, _>("follows_head")? {
        return Ok(None);
    }
    if overflow {
        return Ok(rows[cap]
            .try_get::<Option<i64>, _>("ms")?
            .map(|ms| ms.saturating_add(172800000)));
    }
    Ok(end
        .zip(from)
        .and_then(|(end, start)| next_boundary(end, start, swaps.iter().map(|s| s.ms))))
}

pub async fn refresh(db: &mut PgConnection, chain: i16) -> Result<()> {
    let cfg = limit(db, "indexer.windows").await?;
    let batch = cfg["batch"].as_i64().unwrap_or(8).clamp(1, 32);
    let cap = cfg["max_swaps"].as_i64().unwrap_or(8192).clamp(1, 65536);
    let interval = cfg["tick_ms"].as_i64().unwrap_or(60000).clamp(100, 3600000);
    let mut tx = db.begin().await?;
    let ids:Vec<i64>=sqlx::query_scalar("SELECT pool_id FROM market.pool_due
        WHERE chain_no=$1 AND window_at<=now() ORDER BY window_at,pool_id LIMIT $2 FOR UPDATE SKIP LOCKED")
        .bind(chain).bind(batch.min(65536/cap)).fetch_all(&mut *tx).await?;
    if ids.is_empty() {
        return Ok(());
    }
    let rows = sqlx::query(include_str!("trades.sql"))
        .bind(&ids)
        .bind(cap + 1)
        .fetch_all(&mut *tx)
        .await?;
    let mut deadlines = BTreeMap::new();
    let mut output = vec![];
    let mut start = 0;
    while start < rows.len() {
        let id: i64 = rows[start].try_get("pool_id")?;
        let mut next = start + 1;
        while next < rows.len() && rows[next].try_get::<i64, _>("pool_id")? == id {
            next += 1;
        }
        deadlines.insert(id, derive(&rows[start..next], cap as usize, &mut output)?);
        start = next;
    }
    sqlx::query(include_str!("windows.sql"))
        .bind(Value::Array(output).to_string())
        .execute(&mut *tx)
        .await?;
    let next: Vec<Option<i64>> = ids
        .iter()
        .map(|id| deadlines.get(id).copied().flatten())
        .collect();
    sqlx::query("UPDATE market.pool_due q SET window_at=CASE WHEN d.ms IS NOT NULL THEN
        greatest(timestamptz 'epoch'+d.ms*interval '1 millisecond',now()+$3::bigint*interval '1 millisecond') END
        FROM unnest($1::bigint[],$2::bigint[]) d(id,ms) WHERE q.pool_id=d.id")
        .bind(&ids).bind(next).bind(interval).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn idle_pool_only_wakes_at_a_boundary() {
        assert_eq!(next_boundary(300000, 0, [125000].into_iter()), Some(425000));
        assert_eq!(next_boundary(600000, 0, [125000].into_iter()), Some(725000));
        assert_eq!(next_boundary(200000000, 0, [125000].into_iter()), None);
    }
    #[test]
    fn percent_change_uses_both_trade_sizes() {
        assert_eq!(
            change(&(3.into(), 4.into()), &(6.into(), 4.into())).as_deref(),
            Some("-50000000000000000000e-18")
        );
    }
}
