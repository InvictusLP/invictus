use super::*;
use crate::{
    adapters::Snapshot,
    batch::{Currency, Event, Position, Registration},
    evm::Identity,
};
use alloy_primitives::{Address, hex};
pub async fn register(
    db: &mut PgConnection,
    cursor: Cursor,
    events: &[Event<Registration>],
    creators: &BTreeMap<String, Address>,
    sources: &Snapshot,
) -> Result<()> {
    let mut rows = vec![];
    for e in events {
        let emitter = creators.get(&e.pool).ok_or("missing deployment")?;
        let source = sources.get(emitter).ok_or("unknown deployment")?;
        let (pair, role) = source.rsplit_once('/').ok_or("missing contract role")?;
        let key = match (role, e.pool.split_once(':')) {
            ("poolManager", Some((manager, id))) if manager == hex::encode_prefixed(emitter) => id,
            ("factory", None) => e.pool.as_str(),
            _ => return Err("invalid pool key".into()),
        };
        let reference = hex::decode(key).map_err(|_| "invalid reference")?;
        if reference.len() != if role == "factory" { 20 } else { 32 } {
            return Err("invalid pool reference".into());
        }
        let d = &e.data;
        if d.tokens[0] == d.tokens[1]
            || d.tokens
                .iter()
                .any(|t| matches!(t,Currency::Token(a) if a.is_zero()||a.as_slice()==reference))
        {
            continue;
        }
        let token = |t: &Currency| match t {
            Currency::Native => None,
            Currency::Token(a) => Some(bytes(a.as_slice())),
        };
        let permissions = d.hook.map(|a| u16::from_be_bytes([a[18], a[19]]) & 0x3fff);
        rows.push(json!({"emitter":bytes(emitter.as_slice()),"pair":pair,"pool_ref":bytes(&reference),"t0":token(&d.tokens[0]),"t1":token(&d.tokens[1]),"tick_spacing":d.tick_spacing,"bin_step":d.initial.bin_step,"fee_ppb":d.initial.fee_ppb,"curve":d.initial.extra.get("curve"),"hook":d.hook.map(|a|bytes(a.as_slice())),"permissions":permissions,"height":e.at.height,"hash":hex::encode_prefixed(e.at.block_hash),"ms":e.at.time_ms}));
    }
    insert(db, cursor, rows).await
}

/// A pool its factory listed back, and its first event this indexer read.
/// When it was created stays unknown.
pub(crate) struct Observation {
    pub pool: Address,
    pub identity: Identity,
    pub first: Position,
}
pub(crate) async fn observe(
    db: &mut PgConnection,
    cursor: Cursor,
    pools: &[Observation],
) -> Result<()> {
    let mut rows = vec![];
    for Observation {
        pool,
        identity,
        first,
    } in pools
    {
        let d = &identity.info;
        let [Currency::Token(a), Currency::Token(b)] = &d.tokens else {
            return Err("invalid pool token".into());
        };
        rows.push(json!({"emitter":bytes(identity.factory.as_slice()),"pair":identity.pair,
            "pool_ref":bytes(pool.as_slice()),"t0":bytes(a.as_slice()),"t1":bytes(b.as_slice()),
            "tick_spacing":d.tick_spacing,"fee_ppb":d.initial.fee_ppb,"listed":true,
            "height":first.height,"hash":hex::encode_prefixed(first.block_hash),"observed":first.height,
            "verified":identity.at.height,"verified_hash":bytes(&identity.at.hash)}));
    }
    insert(db, cursor, rows).await
}

async fn insert(db: &mut PgConnection, cursor: Cursor, rows: Vec<Value>) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut tx = db.begin().await?;
    let rev:i64=sqlx::query_scalar("SELECT revision FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps' AND scope='' FOR UPDATE").bind(cursor.chain).fetch_one(&mut *tx).await?;
    if rev != cursor.revision {
        return Err(Error::Cas);
    }
    let accepted: String = sqlx::query_scalar(include_str!("deployments.sql"))
        .bind(cursor.chain)
        .bind(Value::Array(rows).to_string())
        .fetch_one(&mut *tx)
        .await?;
    persist(&mut tx, cursor.chain, &accepted).await?;
    tx.commit().await?;
    Ok(())
}

/// Check all mint standards after insert, including any concurrent winner.
/// Report equal canonical members so the caller can identify refused pools.
pub(crate) async fn persist(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chain: i16,
    accepted: &str,
) -> Result<(u64, Vec<Vec<u8>>)> {
    sqlx::query(include_str!("tokens.sql"))
        .bind(chain)
        .bind(accepted)
        .execute(&mut **tx)
        .await?;
    let rows=sqlx::query("SELECT j.pool_ref,
        a.standard=coalesce(j.standard0,CASE WHEN j.t0 IS NULL THEN 'native' ELSE 'erc20' END)
        AND b.standard=coalesce(j.standard1,CASE WHEN j.t1 IS NULL THEN 'native' ELSE 'erc20' END),
        coalesce(a.equivalent_id,a.token_id)=coalesce(b.equivalent_id,b.token_id)
        FROM jsonb_to_recordset($2::jsonb) j(pool_ref bytea,t0 bytea,t1 bytea,standard0 text,standard1 text)
        LEFT JOIN asset.tokens a ON a.chain_no=$1 AND a.address IS NOT DISTINCT FROM j.t0
        LEFT JOIN asset.tokens b ON b.chain_no=$1 AND b.address IS NOT DISTINCT FROM j.t1")
        .bind(chain).bind(accepted).fetch_all(&mut **tx).await?;
    let mut unpairable = vec![];
    for row in rows {
        if row.try_get::<Option<bool>, _>(1)? != Some(true) {
            return Err("token standard mismatch".into());
        }
        if row.try_get::<bool, _>(2)? {
            unpairable.push(row.try_get(0)?);
        }
    }
    sqlx::query(concat!(
        include_str!("pairs.sql"),
        include_str!("../../../../../packages/db/src/queries/market/orientation.sql")
    ))
    .bind(chain)
    .bind(accepted)
    .execute(&mut **tx)
    .await?;
    let inserted = sqlx::query(include_str!("register.sql"))
        .bind(chain)
        .bind(accepted)
        .execute(&mut **tx)
        .await?
        .rows_affected();
    // The liquidity added before the first observation is unknown, so no later
    // change can make the distribution exact.
    sqlx::query("INSERT INTO market.pool_depth(pool_id,grid,block_number,points,state,reason)
        SELECT p.pool_id,'ticks',j.height,'[]','unavailable','incomplete-history'
        FROM jsonb_to_recordset($1::jsonb) j(deployment_id integer,pool_ref bytea,height bigint,ms bigint)
        JOIN market.pools p USING(deployment_id,pool_ref)
        WHERE j.ms IS NULL AND p.created_block IS NULL AND p.family='tick' AND p.pool_model<>'account'
        ON CONFLICT DO NOTHING")
        .bind(accepted)
        .execute(&mut **tx)
        .await?;
    Ok((inserted, unpairable))
}
