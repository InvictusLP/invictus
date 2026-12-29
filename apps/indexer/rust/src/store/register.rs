use super::*;
use crate::{
    adapters::Snapshot,
    batch::{Currency, Event, Registration},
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
    for query in [
        include_str!("tokens.sql"),
        include_str!("pairs.sql"),
        include_str!("register.sql"),
    ] {
        sqlx::query(query)
            .bind(cursor.chain)
            .bind(&accepted)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}
