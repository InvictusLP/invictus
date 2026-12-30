use super::*;
use alloy_primitives::{Address, hex};

/// Logs passed over, by contract and block.
pub(crate) type Skipped = BTreeMap<(Address, u64), usize>;

/// One quarantine row per contract, counting its logs up to `lastBlock`. A
/// block read again adds nothing.
pub(crate) async fn skip(db: &mut PgConnection, chain: i16, logs: &Skipped) -> Result<()> {
    if logs.is_empty() {
        return Ok(());
    }
    let rows = logs
        .iter()
        .map(|((a, height), n)| json!({"emitter":hex::encode_prefixed(a),"height":height,"logs":n}))
        .collect::<Vec<_>>();
    sqlx::query(include_str!("skipped.sql"))
        .bind(chain)
        .bind(Value::Array(rows).to_string())
        .execute(db)
        .await?;
    Ok(())
}
