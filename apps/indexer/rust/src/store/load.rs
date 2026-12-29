use super::*;
use crate::adapters::Snapshot;
use alloy_primitives::Address;

pub struct Loaded {
    pub directory: Directory,
    pub sources: Snapshot,
    pub drafts: BTreeMap<String, Draft>,
}
/// Two batched reads, including factories with no pools yet. A manager never
/// falls back to a contract address when its id is missing.
pub async fn load(db: &mut PgConnection, chain: i16) -> Result<Loaded> {
    let mut sources = Snapshot::new();
    let emitters = sqlx::query(
        "SELECT c.address::bytea, p.slug||'/'||v.slug||'/'||
        CASE c.role WHEN 'factory' THEN 'factory' ELSE 'poolManager' END
        FROM dex.contracts c JOIN dex.deployments d USING(deployment_id)
        JOIN dex.variants v USING(variant_id) JOIN dex.protocols p USING(protocol_id)
        WHERE d.chain_no=$1 AND d.vm='evm' AND c.role IN ('factory','pool_manager')",
    )
    .bind(chain)
    .fetch_all(&mut *db)
    .await?;
    for row in emitters {
        let raw: Vec<u8> = row.try_get(0)?;
        let address =
            Address::from(<[u8; 20]>::try_from(raw).map_err(|_| "invalid deployment address")?);
        let source: String = row.try_get(1)?;
        if invictus_carbon_events::evm::REGISTRY
            .iter()
            .any(|(k, _)| *k == source)
            && sources.insert(address, source).is_some()
        {
            return Err("ambiguous deployment".into());
        }
    }
    let rows=sqlx::query("SELECT p.pool_id,p.pool_ref::bytea AS pool_ref,p.pool_model='contract' AS contract,
 m.address::bytea AS manager,t0.decimals::int AS d0,t1.decimals::int AS d1,p.bin_step::int,
 p.family='oracle' OR coalesce(p.curve='stable',false) AS by_amounts,
 s.sqrt_price::text,s.tick,s.active_bin_id,s.liquidity::text,s.reserve0::text,s.reserve1::text,
 s.fee_ppb::text,s.extra::text,protocol.slug||'/'||v.slug AS pair
 FROM market.pools p JOIN asset.tokens t0 ON t0.token_id=p.token0_id
 JOIN asset.tokens t1 ON t1.token_id=p.token1_id
 JOIN dex.variants v ON v.variant_id=p.variant_id JOIN dex.protocols protocol ON protocol.protocol_id=v.protocol_id
 LEFT JOIN dex.contracts m ON m.deployment_id=p.deployment_id AND m.role='pool_manager'
 LEFT JOIN market.pool_state s ON s.pool_id=p.pool_id
 WHERE p.chain_no=$1 AND p.status IN ('discovered','verified')").bind(chain).fetch_all(db).await?;
    let mut directory = Directory::new();
    let mut drafts = BTreeMap::new();
    for row in rows {
        let id: i64 = row.try_get("pool_id")?;
        let pair: String = row.try_get("pair")?;
        let reference: Vec<u8> = row.try_get("pool_ref")?;
        let (address, role, key) = if row.try_get::<bool, _>("contract")? {
            let role = if matches!(pair.as_str(), "uniswap/v2" | "ramses/v2" | "ramses/dlmm") {
                "pair"
            } else {
                "pool"
            };
            let key = alloy_primitives::hex::encode_prefixed(&reference);
            (reference, role, key)
        } else {
            let Some(manager) = row.try_get::<Option<Vec<u8>>, _>("manager")? else {
                continue;
            };
            if reference.len() != 32 {
                return Err("invalid singleton reference".into());
            }
            let key = format!(
                "{}:{}",
                alloy_primitives::hex::encode_prefixed(&manager),
                alloy_primitives::hex::encode_prefixed(reference)
            );
            (manager, "poolManager", key)
        };
        let address = Address::from(<[u8; 20]>::try_from(address).map_err(|_| "invalid emitter")?);
        let source = format!("{pair}/{role}");
        if sources
            .insert(address, source.clone())
            .is_some_and(|s| s != source)
        {
            return Err("conflicting pool sources".into());
        }
        let bin_step = row
            .try_get::<Option<i32>, _>("bin_step")?
            .map(u16::try_from)
            .transpose()
            .map_err(|_| "invalid bin step")?;
        let scale = match (
            row.try_get::<Option<i32>, _>("d0")?,
            row.try_get::<Option<i32>, _>("d1")?,
        ) {
            (Some(a), Some(b)) => Some(Scale {
                decimals: [
                    a.try_into().map_err(|_| "invalid decimals")?,
                    b.try_into().map_err(|_| "invalid decimals")?,
                ],
                bin_step,
                by_amounts: row.try_get("by_amounts")?,
            }),
            _ => None,
        };
        let number = |name: &str| -> Result<Option<invictus_carbon_events::Int>> {
            row.try_get::<Option<String>, _>(name)?
                .map(|s| {
                    s.parse()
                        .map_err(|_| Error::Invalid("invalid draft amount"))
                })
                .transpose()
        };
        let draft = Draft {
            bin_step,
            sqrt_price: number("sqrt_price")?,
            tick: row.try_get("tick")?,
            liquidity: number("liquidity")?,
            active_bin: row
                .try_get::<Option<i32>, _>("active_bin_id")?
                .map(u32::try_from)
                .transpose()
                .map_err(|_| "invalid bin")?,
            reserves: match (number("reserve0")?, number("reserve1")?) {
                (Some(x), Some(y)) => Some([x, y]),
                (None, None) => None,
                _ => return Err("incomplete reserve pair".into()),
            },
            fee_ppb: row
                .try_get::<Option<String>, _>("fee_ppb")?
                .map(|s| s.parse())
                .transpose()
                .map_err(|_| "invalid fee")?,
            extra: match row.try_get::<Option<String>, _>("extra")? {
                None => Default::default(),
                Some(text) => serde_json::from_str(&text).map_err(|_| "invalid draft metadata")?,
            },
        };
        if directory.insert(key.clone(), Pool { id, scale }).is_some() {
            return Err("duplicate pool identity".into());
        }
        drafts.insert(key, draft);
    }
    Ok(Loaded {
        directory,
        sources,
        drafts,
    })
}
