//! A v3 contract holds its own tokens. A singleton does not. Reserve a
//! backoff slot before RPC, and fence the answer with the committed tip.
use super::*;
use crate::evm::{Endpoint, Limits, Source};
use alloy_primitives::{Address, U256};

type Contract = (i64, Vec<u8>, Vec<u8>, Vec<u8>);

pub(crate) async fn refresh<E: Endpoint>(
    db: &mut PgConnection,
    cursor: Cursor,
    source: &mut Source<E>,
    limits: Limits,
) -> Result<()> {
    let Some(tip) = cursor.tip else {
        return Ok(());
    };
    let cfg = windows::limit(db, "indexer.balances").await?;
    let calls = cfg["calls"].as_i64().unwrap_or(64).clamp(0, 1024);
    let seconds = cfg["interval_s"].as_i64().unwrap_or(60).clamp(60, 86400);
    let page:Vec<Contract>=sqlx::query_as("WITH due AS (
      SELECT q.pool_id,p.pool_ref,a.address AS a,b.address AS b FROM market.pool_due q
      JOIN market.pools p USING(pool_id) JOIN asset.tokens a ON a.token_id=p.token0_id
      JOIN asset.tokens b ON b.token_id=p.token1_id
      WHERE q.chain_no=$1 AND q.trade_block IS NOT NULL AND p.family='tick' AND p.pool_model='contract'
        AND p.status='verified' AND a.address IS NOT NULL AND b.address IS NOT NULL
        AND (q.balance_at IS NULL OR q.balance_at<=now())
      ORDER BY balance_at NULLS FIRST,q.pool_id LIMIT $2 FOR UPDATE OF q SKIP LOCKED
    )
    UPDATE market.pool_due q SET balance_at=now()+$3::bigint*interval '1 second'
    FROM due d WHERE d.pool_id=q.pool_id RETURNING q.pool_id,d.pool_ref,d.a,d.b")
        .bind(cursor.chain).bind(calls/2).bind(seconds).fetch_all(&mut *db).await?;
    if page.is_empty() {
        return Ok(());
    }
    let pools = page
        .iter()
        .map(|(_, p, a, b)| [p, a, b].map(|v| Address::from_slice(v)))
        .collect::<Vec<_>>();
    let answers = source.balances(&pools, limits, tip);
    let mut holdings = vec![];
    for (n, (id, _, _, _)) in page.iter().enumerate() {
        let word = |offset: usize| {
            answers
                .as_ref()
                .ok()?
                .get(2 * n + offset)?
                .as_ref()
                .map(|v| U256::from_be_bytes(*v).to_string())
        };
        holdings.push(json!({"pool_id":id,"x":word(0),"y":word(1)}));
    }
    sqlx::query("WITH fresh AS (
      SELECT j.pool_id,j.x,j.y FROM jsonb_to_recordset($1::jsonb) j(pool_id bigint,x numeric,y numeric)
      JOIN network.checkpoints c ON c.chain_no=$2 AND c.scope='' AND c.dataset='swaps'
       AND c.revision=$3 AND c.cursor_block=$4
      FOR SHARE OF c
    ), acknowledged AS (
      UPDATE market.pool_due q SET trade_block=NULL,balance_block=$4
      FROM fresh f WHERE q.pool_id=f.pool_id AND f.x IS NOT NULL AND f.y IS NOT NULL AND q.trade_block<=$4
    )
    UPDATE market.pool_state s SET reserve0=CASE WHEN f.y IS NOT NULL THEN f.x END,
       reserve1=CASE WHEN f.x IS NOT NULL THEN f.y END
    FROM fresh f WHERE f.pool_id=s.pool_id AND s.block_number<=$4
      AND (s.reserve0,s.reserve1) IS DISTINCT FROM (f.x,f.y)")
    .bind(Value::Array(holdings).to_string()).bind(cursor.chain).bind(cursor.revision)
    .bind(bigint(tip.height)?).execute(&mut *db).await?;
    Ok(())
}
