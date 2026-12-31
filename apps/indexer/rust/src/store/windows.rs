//! The refresh reads at most 2880 minute buckets per pool and receives at most
//! ten disjoint spans per pool from Postgres. Only repair reads raw events.
use super::*;
use invictus_data::windows::{FRAMES, Span, Sum, edges, span_sums};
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

// The oldest retained minute in each span reaches the next edge first.
fn next_boundary(end: i64, start: i64, times: impl Iterator<Item = i64>) -> Option<i64> {
    times
        .chain([start.saturating_sub(60000)])
        .flat_map(|at| {
            FRAMES.into_iter().flat_map(move |(_, seconds)| {
                [1000, 2000].map(move |factor| at.saturating_add(seconds * factor))
            })
        })
        .filter(|at| *at > end)
        .min()
}

fn derive(rows: &[PgRow], output: &mut Vec<Value>) -> Result<Option<i64>> {
    let first = &rows[0];
    let id: i64 = first.try_get("pool_id")?;
    let end: Option<i64> = first.try_get("end_ms")?;
    let from: Option<i64> = first.try_get("start_ms")?;
    let mut spans = Vec::new();
    for row in rows {
        let Some(ms) = row.try_get::<Option<i64>, _>("ms")? else {
            continue;
        };
        let units = |key: &str| -> Result<Option<Int>> {
            row.try_get::<Option<String>, _>(key)?
                .map(|v| v.parse().map_err(|_| "invalid minute amount".into()))
                .transpose()
        };
        spans.push(Span {
            ms,
            close: units("quote")?.zip(units("base")?),
            totals: Sum {
                volume: units("volume")?,
                fees: units("fees")?,
                swaps: row
                    .try_get::<i64, _>("swaps")?
                    .try_into()
                    .map_err(|_| "invalid swaps")?,
                buys: row
                    .try_get::<i64, _>("buys")?
                    .try_into()
                    .map_err(|_| "invalid buys")?,
            },
        });
    }
    let aggregate = span_sums(end.unwrap_or_default(), from.unwrap_or(i64::MAX), &spans);
    for ((frame, seconds), [now, before]) in FRAMES.into_iter().zip(aggregate) {
        let dollars = |v: Option<&Int>, scale: i16| v.map(|n| format!("{n}e-{scale}"));
        let gap = now.is_none().then_some("incomplete swap coverage");
        let pct = now.as_ref().and_then(|n| {
            if n.swaps == 0 {
                return None;
            }
            let cut = end?.div_euclid(60000) * 60000 - seconds * 1000;
            let prior = spans.iter().find(|s| s.ms <= cut)?;
            change(spans.first()?.close.as_ref()?, prior.close.as_ref()?)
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
    Ok(end
        .zip(from)
        .and_then(|(end, start)| next_boundary(end, start, spans.iter().map(|s| s.ms))))
}

/// Lets this transaction change minutes of any number of pools in compressed days. The default limit counts every row
/// of each touched segment, and one page of busy pools exceeds it.
pub(super) async fn unpack(db: &mut PgConnection) -> Result<()> {
    sqlx::query("SET LOCAL timescaledb.max_tuples_decompressed_per_dml_transaction=0")
        .execute(db)
        .await?;
    Ok(())
}

pub(super) async fn replace_minutes(
    db: &mut PgConnection,
    ids: &[i64],
    seconds: &[i64],
) -> Result<()> {
    unpack(db).await?;
    sqlx::query(include_str!("minutes.sql"))
        .bind(ids)
        .bind(seconds)
        .execute(db)
        .await?;
    Ok(())
}

// Consume at most one repair page. Overlapping observation intervals coalesce in Postgres.
// A partial page stays due, and its old windows are never replaced by a partial calculation.
async fn repair(db: &mut PgConnection, ids: &[i64], limit: i64) -> Result<Vec<i64>> {
    let pending: Vec<(i64, i64, bool)> = sqlx::query_as(include_str!("repair.sql"))
        .bind(ids)
        .bind(limit + 1)
        .fetch_all(&mut *db)
        .await?;
    let page = &pending[..pending.len().min(limit as usize)];
    let (pools, seconds): (Vec<_>, Vec<_>) = page.iter().map(|&(id, at, _)| (id, at)).unzip();
    if !pools.is_empty() {
        replace_minutes(db, &pools, &seconds).await?;
    }
    if let Some(&(id, at, rebuilding)) = pending.get(limit as usize) {
        sqlx::query("UPDATE market.pool_due SET rebuild_from_at=CASE WHEN $3 THEN to_timestamp($2::bigint) END,
          revalue=CASE WHEN $3 THEN revalue ELSE revalue*tstzmultirange(tstzrange(to_timestamp($2::bigint),NULL,'[)')) END
         WHERE pool_id=$1").bind(id).bind(at).bind(rebuilding).execute(&mut *db).await?;
    }
    let cut = pending.get(limit as usize).map(|v| v.0);
    Ok(ids
        .iter()
        .copied()
        .filter(|id| cut.is_none_or(|cut| *id < cut))
        .collect())
}

struct Limits {
    batch: i64,
    minutes: i64,
    interval: i64,
    pages: usize,
}
impl Limits {
    fn read(cfg: &Value) -> Self {
        let batch = cfg["batch"].as_i64().unwrap_or(512).clamp(1, 1024);
        let minutes = cfg["repair_minutes"].as_i64().unwrap_or(512).clamp(1, 4096);
        let interval = cfg["tick_ms"].as_i64().unwrap_or(60000).clamp(100, 3600000);
        let pages = cfg["pages"].as_u64().unwrap_or(8).clamp(1, 16) as usize;
        Self {
            batch,
            minutes,
            interval,
            pages,
        }
    }
}

pub async fn refresh(db: &mut PgConnection, chain: i16) -> Result<()> {
    let limits = Limits::read(&limit(db, "indexer.windows").await?);
    for _ in 0..limits.pages {
        if !page(db, chain, &limits).await? {
            break;
        }
    }
    Ok(())
}

// Release locks between pages. A short page yields immediately to block ingestion.
async fn page(db: &mut PgConnection, chain: i16, limits: &Limits) -> Result<bool> {
    let mut tx = db.begin().await?;
    let ids:Vec<i64>=sqlx::query_scalar("SELECT pool_id FROM market.pool_due
        WHERE chain_no=$1 AND window_at<=now() ORDER BY window_at,pool_id LIMIT $2 FOR UPDATE SKIP LOCKED")
        .bind(chain).bind(limits.batch).fetch_all(&mut *tx).await?;
    if ids.is_empty() {
        return Ok(false);
    }
    let taken = ids.len();
    let ids = repair(&mut tx, &ids, limits.minutes).await?;
    let rows = sqlx::query(include_str!("trades.sql"))
        .bind(&ids)
        .bind(edges())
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
        deadlines.insert(id, derive(&rows[start..next], &mut output)?);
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
    sqlx::query("UPDATE market.pool_due q SET rebuild_from_at=NULL,revalue='{}',window_at=CASE WHEN d.ms IS NOT NULL THEN
        greatest(timestamptz 'epoch'+d.ms*interval '1 millisecond',now()+$3::bigint*interval '1 millisecond') END
        FROM unnest($1::bigint[],$2::bigint[]) d(id,ms) WHERE q.pool_id=d.id")
        .bind(&ids).bind(next).bind(limits.interval).execute(&mut *tx).await?;
    tx.commit().await?;
    // A page cut by the repair budget continues too, even when few pools are due.
    Ok(taken == limits.batch as usize || ids.len() < taken)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn due_capacity_is_bounded_and_configurable() {
        let default = Limits::read(&Value::Null);
        let pages = 100_000usize.div_ceil(default.batch as usize);
        assert_eq!(pages, 196);
        assert_eq!(pages.div_ceil(default.pages), 25);
        assert_eq!(default.minutes, 512);
        let limited = Limits::read(&json!({"batch":10,"pages":2,"repair_minutes":42}));
        assert_eq!((limited.batch, limited.pages, limited.minutes), (10, 2, 42));
    }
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
