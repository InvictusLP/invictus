//! Resolve a pool and its mint accounts against the chain's active deployments.
use super::Account;
use crate::store::{self, Error};
use invictus_protocols::{
    Variant,
    meteora::{damm, dlmm},
    raydium::{clmm, cpmm},
    solana::{base58, from_base58},
};
use serde_json::json;
use sqlx::{Connection, PgConnection, Row};
use std::collections::BTreeMap;

pub struct Registration<'a> {
    pub key: &'a str,
    pub pool: &'a Account,
    pub mints: &'a BTreeMap<String, Account>,
    pub slot: u64,
    /// Set only when the instruction at this slot created the pool.
    pub created_ms: Option<u64>,
}
#[derive(Default)]
pub struct Report {
    pub inserted: u64,
    pub refused: Vec<(String, &'static str)>,
}
struct Named {
    mints: [String; 2],
    spacing: Option<u16>,
    step: Option<u16>,
}
fn identify(account: &Account) -> Option<Named> {
    let a = account.view();
    let mut spacing = None;
    let mut step = None;
    let mints = if a.owner == Variant::Dlmm.program().to_string() {
        let p = dlmm::decode_pool(a, a.owner).ok()?;
        step = Some(p.bin_step);
        [p.token_x_mint, p.token_y_mint]
    } else if a.owner == Variant::Damm.program().to_string() {
        let p = damm::decode_pool(a, a.owner).ok()?;
        [p.token_a_mint, p.token_b_mint]
    } else if a.owner == Variant::Clmm.program().to_string() {
        let p = clmm::decode_pool(a, a.owner).ok()?;
        spacing = Some(p.tick_spacing);
        [p.token_mint0, p.token_mint1]
    } else if a.owner == Variant::PumpSwap.program().to_string() {
        let p = invictus_protocols::pump::amm::pool(a).ok()?;
        [p.base_mint.to_string(), p.quote_mint.to_string()]
    } else if a.owner == Variant::Cpmm.program().to_string() {
        let p = cpmm::decode_pool(a, a.owner).ok()?;
        [p.token0_mint, p.token1_mint]
    } else {
        return None;
    };
    Some(Named {
        mints,
        spacing,
        step,
    })
}
pub fn mints(pool: &Account) -> Option<[String; 2]> {
    Some(identify(pool)?.mints)
}
pub(super) fn address(s: &str) -> Option<Vec<u8>> {
    if s.len() > 44 {
        return None;
    }
    from_base58(s).filter(|b| b.len() == 32)
}
pub(super) async fn deployments(
    db: &mut PgConnection,
    chain: i16,
) -> Result<BTreeMap<String, sqlx::postgres::PgRow>, Error> {
    let rows=sqlx::query("SELECT c.address::bytea,d.deployment_id,d.variant_id,v.family,v.pool_model,n.caip2,v.slug
        FROM dex.contracts c JOIN dex.deployments d USING(deployment_id)
        JOIN dex.variants v ON v.variant_id=d.variant_id JOIN network.chains n ON n.chain_no=d.chain_no
        WHERE d.chain_no=$1 AND d.vm='svm' AND d.status<>'retired' AND c.role='program'")
        .bind(chain).fetch_all(db).await?;
    let mut deployments = BTreeMap::new();
    for row in rows {
        let key = base58(&row.try_get::<Vec<u8>, _>(0)?);
        if deployments.insert(key, row).is_some() {
            return Err("ambiguous deployment".into());
        }
    }
    Ok(deployments)
}
pub(super) fn standard(mint: &Account) -> Option<&'static str> {
    match mint.owner.as_str() {
        "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" => Some("spl"),
        "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" => Some("spl_2022"),
        _ => None,
    }
}
pub async fn register(
    db: &mut PgConnection,
    chain: i16,
    reads: &[Registration<'_>],
) -> Result<Report, Error> {
    let mut tx = db.begin().await?;
    let report = register_in(&mut tx, chain, reads).await?;
    tx.commit().await?;
    Ok(report)
}

pub(super) async fn register_in(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chain: i16,
    reads: &[Registration<'_>],
) -> Result<Report, Error> {
    let deployments = deployments(tx, chain).await?;
    let mut report = Report::default();
    let mut accepted = vec![];
    for read in reads {
        let mut refuse = |reason| report.refused.push((read.key.to_owned(), reason));
        let Some(row) = deployments.get(&read.pool.owner) else {
            refuse("unknown-program");
            continue;
        };
        let (Some(named), Some(reference)) = (identify(read.pool), address(read.key)) else {
            refuse("undecodable");
            continue;
        };
        let token = |k: &str| {
            let standard = standard(read.mints.get(k)?)?;
            Some((store::bytes(&address(k)?), standard))
        };
        let [Some((a, sa)), Some((b, sb))] = named.mints.each_ref().map(|k| token(k)) else {
            refuse("unknown-mint-owner");
            continue;
        };
        accepted.push(json!({"pool_ref":store::bytes(&reference),"vm":"svm","deployment_id":row.try_get::<i32,_>(1)?,
            "variant_id":row.try_get::<i16,_>(2)?,"family":row.try_get::<String,_>(3)?,"pool_model":row.try_get::<String,_>(4)?,
            "chain":row.try_get::<String,_>(5)?,"t0":a,"t1":b,"standard0":sa,"standard1":sb,"key0":named.mints[0],
            "key1":named.mints[1],"height":read.slot,"ms":read.created_ms,"bin_step":named.step,"tick_spacing":named.spacing}));
    }
    if !accepted.is_empty() {
        let rows = serde_json::to_string(&accepted).map_err(|_| "invalid pool registration")?;
        let (inserted, failed) = store::persist(tx, chain, &rows).await?;
        report.inserted = inserted;
        report
            .refused
            .extend(failed.iter().map(|k| (base58(k), "same_pair_member")));
    }
    Ok(report)
}
