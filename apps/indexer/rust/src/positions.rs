//! The concentrated liquidity positions of the wallets users follow, read from the position manager's own state at one block.
//! Multicall work is linear in wallets and candidate ids. Missing v4 ids also need indexed Transfer ranges.
use crate::{
    evm::{Call, Endpoint, Failure, Limits, Source, address, ask},
    fork::{Block, Hash},
    store::{self, Error, bytes},
};
use alloy_primitives::{Address, I256, U256, hex};
use invictus_protocols::{Int, uniswap::v3};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, Row};
use std::{
    collections::{BTreeMap, BTreeSet},
    num::NonZeroUsize,
};

mod v4;

type Result<T> = std::result::Result<T, Error>;
/// The two tokens and the fee (tick spacing on Slipstream), which name one pool of a factory.
type Key = (Address, Address, u32);

pub struct Manager {
    pair: String,
    deployment: i32,
    address: Address,
    factory: Address,
    view: Option<Address>,
}
impl Manager {
    fn slipstream(&self) -> bool {
        self.pair.ends_with("/slipstream")
    }
}
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub written: u64,
    pub burned: u64,
    /// Positions beyond the per-wallet bound. The newest are the ones read.
    pub beyond: u64,
    /// Positions whose pool the registry refuses.
    pub refused: u64,
}
#[derive(Debug, PartialEq, Eq)]
struct Position {
    operator: Address,
    key: Key,
    range: [i32; 2],
    liquidity: U256,
    growth: [U256; 2],
    owed: [U256; 2],
}

impl From<Failure> for Error {
    fn from(failure: Failure) -> Self {
        Self::Invalid(match failure {
            Failure::Unavailable => "RPC unavailable",
            Failure::Invalid => "invalid RPC answer",
            Failure::TooLarge | Failure::TooWide => "RPC answer too large",
        })
    }
}

pub async fn managers(db: &mut PgConnection, chain: i16) -> Result<Vec<Manager>> {
    sqlx::query(
        "SELECT d.deployment_id,m.address::bytea,f.address::bytea,p.slug||'/'||v.slug AS pair,s.address::bytea FROM dex.deployments d
         JOIN dex.variants v USING(variant_id) JOIN dex.protocols p USING(protocol_id)
         JOIN dex.contracts m ON m.deployment_id=d.deployment_id AND m.role='position_manager'
         JOIN dex.contracts f ON f.deployment_id=d.deployment_id AND f.role=CASE WHEN v.slug='v4' THEN 'pool_manager' ELSE 'factory' END
         LEFT JOIN dex.contracts s ON s.deployment_id=d.deployment_id AND s.role='state_view' AND v.slug='v4'
         WHERE d.chain_no=$1 AND d.vm='evm' AND d.status<>'retired' AND
           (p.slug,v.slug) IN (('uniswap','v4'),('uniswap','v3'),('pancake','v3'),('aerodrome','slipstream'),('velodrome','slipstream'))
         ORDER BY pair,d.deployment_id",
    )
    .bind(chain)
    .fetch_all(db)
    .await?
    .into_iter()
    .map(|row| {
        Ok(Manager {
            pair: row.try_get(3)?,
            deployment: row.try_get(0)?,
            address: account(row.try_get(1)?)?,
            factory: account(row.try_get(2)?)?,
            view: row.try_get::<Option<Vec<u8>>, _>(4)?.map(account).transpose()?,
        })
    })
    .collect()
}
fn account(raw: Vec<u8>) -> Result<Address> {
    Address::try_from(raw.as_slice()).map_err(|_| "invalid address".into())
}

pub async fn tracked(db: &mut PgConnection) -> Result<BTreeSet<Address>> {
    sqlx::query_scalar("SELECT address::bytea FROM wallet.tracked_addresses WHERE vm='evm'")
        .fetch_all(db)
        .await?
        .into_iter()
        .map(account)
        .collect()
}

/// `positions(uint256)` returns twelve words: nonce, operator, tokens, fee, range, liquidity, fee checkpoints, owed.
fn decode(data: &[u8]) -> Option<Position> {
    let words = data
        .chunks(32)
        .map(|w| w.try_into().ok())
        .collect::<Option<Vec<Hash>>>()?;
    let words: [Hash; 12] = words.try_into().ok()?;
    let number = |i: usize, bits: usize| {
        let n = U256::from_be_bytes(words[i]);
        (n.bit_len() <= bits).then_some(n)
    };
    let tick = |i: usize| {
        i32::try_from(I256::from_be_bytes(words[i]))
            .ok()
            .filter(|t| t.unsigned_abs() <= 887_272)
    };
    let position = Position {
        operator: address(words[1])?,
        key: (address(words[2])?, address(words[3])?, number(4, 24)?.to()),
        range: [tick(5)?, tick(6)?],
        liquidity: number(7, 128)?,
        growth: [number(8, 256)?, number(9, 256)?],
        owed: [number(10, 128)?, number(11, 128)?],
    };
    (position.range[0] < position.range[1]).then_some(position)
}
fn word(answer: &Option<Vec<u8>>) -> Result<Hash> {
    answer
        .as_deref()
        .and_then(|a| a.try_into().ok())
        .ok_or_else(|| Failure::Invalid.into())
}
fn small(n: usize) -> Hash {
    U256::from(n).to_be_bytes()
}
/// The shortest big-endian bytes, as the wallet history names an NFT.
fn reference(id: &Hash) -> &[u8] {
    &id[id.iter().position(|&b| b != 0).unwrap_or(31)..]
}

/// Read every position the wallets hold at the head and store it. A position a wallet no longer holds keeps being
/// read until its new owner, or its burn, is stored.
pub async fn read<E: Endpoint>(
    db: &sqlx::PgPool,
    source: &mut Source<E>,
    chain: i16,
    managers: &[Manager],
    wallets: &[Address],
    limits: Limits,
    max: NonZeroUsize,
) -> Result<Report> {
    let mut report = Report::default();
    if wallets.is_empty() {
        return Ok(report);
    }
    let tip = source.head()?;
    let time = source.time_ms(tip).ok_or("missing head time")?;
    let calls = managers
        .iter()
        .flat_map(|m| {
            wallets
                .iter()
                .map(move |w| ask(m.address, "balanceOf(address)", &[w.into_word().0]))
        })
        .collect::<Vec<_>>();
    let balances = source.pinned(&calls, limits, tip)?;
    let page = Page {
        db,
        chain,
        wallets,
        limits,
        max,
        tip,
        time,
    };
    let mut failure = None;
    for (manager, counts) in managers.iter().zip(balances.chunks_exact(wallets.len())) {
        // One deployment's failed call must not prevent another's positions from being read.
        if let Err(e) = read_manager(&page, source, manager, counts, &mut report).await {
            failure = Some(e);
        }
    }
    failure.map_or(Ok(report), Err)
}

struct Page<'a> {
    db: &'a sqlx::PgPool,
    chain: i16,
    wallets: &'a [Address],
    limits: Limits,
    max: NonZeroUsize,
    tip: Block,
    time: u64,
}

async fn read_manager<E: Endpoint>(
    page: &Page<'_>,
    source: &mut Source<E>,
    manager: &Manager,
    counts: &[Option<Vec<u8>>],
    report: &mut Report,
) -> Result<()> {
    if manager.pair == "uniswap/v4" {
        return v4::read(
            page,
            source,
            manager,
            manager.view.ok_or("missing v4 state view")?,
            counts,
            report,
        )
        .await;
    }
    let Page {
        db,
        chain,
        wallets,
        limits,
        max,
        tip,
        time,
    } = *page;
    let mut ids = held(
        source,
        manager,
        wallets.iter().zip(counts),
        limits,
        max,
        tip,
        report,
    )?;
    ids.extend(stored(&mut *db.acquire().await?, manager, wallets).await?);

    let ids = ids.into_iter().collect::<Vec<_>>();
    let calls = ids
        .iter()
        .flat_map(|id| {
            ["positions(uint256)", "ownerOf(uint256)"]
                .map(|name| ask(manager.address, name, &[*id]))
        })
        .collect::<Vec<Call>>();
    let answers = source.pinned(&calls, limits, tip)?;
    let mut positions = vec![];
    let mut burned = vec![];
    for (id, answer) in ids.iter().zip(answers.chunks_exact(2)) {
        match answer {
            [None, None] => burned.push(bytes(reference(id))),
            [Some(data), owner @ Some(_)] => positions.push((
                id,
                decode(data).ok_or(Failure::Invalid)?,
                address(word(owner)?).ok_or(Failure::Invalid)?,
            )),
            _ => return Err(Failure::Invalid.into()),
        }
    }
    if positions.is_empty() && burned.is_empty() {
        return Ok(());
    }
    let keys = positions.iter().map(|p| p.1.key).collect();
    let pools = pools(source, manager, keys, limits, tip)?;
    for (_, p, _) in &positions {
        let spacing = pools.get(&p.key).ok_or(Failure::Invalid)?.1;
        if p.range.iter().any(|tick| tick % spacing != 0) {
            return Err(Failure::Invalid.into());
        }
    }
    let unclaimed = unclaimed(source, manager, &positions, &pools, limits, tip)?;
    let rows = positions
        .iter()
        .zip(&unclaimed)
        .map(|((id, p, owner), unclaimed)| {
            let pool = pools.get(&p.key).ok_or("position without a pool")?.0;
            let text = |n: [U256; 2]| n.map(|n| n.to_string());
            Ok(json!({"id":bytes(reference(id)),"pool":bytes(pool.as_slice()),"owner":bytes(owner.as_slice()),
                "operator":(!p.operator.is_zero()).then(||bytes(p.operator.as_slice())),
                "lower":p.range[0],"upper":p.range[1],"liquidity":p.liquidity.to_string(),
                "state":{"feeGrowthInside":text(p.growth),"tokensOwed":text(p.owed),
                    "unclaimed":{"amounts":unclaimed.each_ref().map(Int::to_string),"at":time/1000}}}))
        })
        .collect::<Result<Vec<Value>>>()?;

    let mut db = db.acquire().await?;
    let mut tx = db.begin().await?;
    let refused = register(&mut tx, chain, manager, &pools, tip).await?;
    report.refused += positions
        .iter()
        .filter(|(_, p, _)| refused.contains(&pools[&p.key].0))
        .count() as u64;
    save(tx, page, manager, rows, burned, report).await
}

async fn save(
    mut tx: sqlx::Transaction<'_, sqlx::Postgres>,
    page: &Page<'_>,
    manager: &Manager,
    rows: Vec<Value>,
    burned: Vec<String>,
    report: &mut Report,
) -> Result<()> {
    let Page {
        tip, chain, time, ..
    } = *page;
    let height = i64::try_from(tip.height).map_err(|_| "height exceeds Postgres bigint")?;
    report.written += sqlx::query(include_str!("store/positions.sql"))
        .bind(chain)
        .bind(manager.deployment)
        .bind(Value::Array(rows).to_string())
        .bind(height)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    // The burn happened at or before this block. The wallet history holds the exact one.
    report.burned += sqlx::query(
        "UPDATE market.positions p SET status='closed',liquidity=0,closed_block=$3,block_number=$3,
           closed_at=timestamptz 'epoch'+$4::bigint*interval '1 millisecond',revision=p.revision+1
         FROM market.pools pool WHERE pool.pool_id=p.pool_id AND pool.deployment_id=$1 AND p.status='open'
           AND p.position_ref IN (SELECT r::bytea FROM jsonb_array_elements_text($2::jsonb) r) AND p.block_number<$3",
    )
    .bind(manager.deployment)
    .bind(json!(burned).to_string())
    .bind(height)
    .bind(i64::try_from(time).map_err(|_| "invalid head time")?)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    Ok(())
}

fn held<'a, E: Endpoint>(
    source: &mut Source<E>,
    manager: &Manager,
    balances: impl Iterator<Item = (&'a Address, &'a Option<Vec<u8>>)>,
    limits: Limits,
    max: NonZeroUsize,
    tip: Block,
    report: &mut Report,
) -> Result<BTreeSet<Hash>> {
    let mut calls = vec![];
    for (wallet, balance) in balances {
        let count = usize::try_from(U256::from_be_bytes(word(balance)?))
            .map_err(|_| Error::from(Failure::Invalid))?;
        let first = count.saturating_sub(max.get());
        report.beyond = report
            .beyond
            .checked_add(first as u64)
            .ok_or(Failure::Invalid)?;
        calls.extend((first..count).map(|i| {
            ask(
                manager.address,
                "tokenOfOwnerByIndex(address,uint256)",
                &[wallet.into_word().0, small(i)],
            )
        }));
    }
    source
        .pinned(&calls, limits, tip)?
        .iter()
        .map(word)
        .collect()
}

async fn stored(
    db: &mut PgConnection,
    manager: &Manager,
    wallets: &[Address],
) -> Result<Vec<Hash>> {
    let rows: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT p.position_ref FROM market.positions p JOIN market.pools pool USING(pool_id)
         WHERE p.owner IN (SELECT w::bytea FROM jsonb_array_elements_text($1::jsonb) w)
           AND p.status='open' AND pool.deployment_id=$2",
    )
    .bind(
        wallets
            .iter()
            .map(|w| json!(bytes(w.as_slice())))
            .collect::<Value>()
            .to_string(),
    )
    .bind(manager.deployment)
    .fetch_all(db)
    .await?;
    rows.iter()
        .map(|r| {
            U256::try_from_be_slice(r)
                .map(|n| n.to_be_bytes())
                .ok_or_else(|| "invalid position reference".into())
        })
        .collect()
}

/// What collecting would pay now, per token: what is owed already, a withdrawn principal included, and the fees since.
/// The pool's price and growth are read once, and each of its range ends once.
fn unclaimed<E: Endpoint>(
    source: &mut Source<E>,
    manager: &Manager,
    positions: &[(&Hash, Position, Address)],
    pools: &BTreeMap<Key, (Address, i32)>,
    limits: Limits,
    tip: Block,
) -> Result<Vec<[Int; 2]>> {
    let earning = || {
        positions
            .iter()
            .map(|p| &p.1)
            .filter(|p| !p.liquidity.is_zero())
    };
    let mut calls = BTreeMap::new();
    for p in earning() {
        let pool = pools.get(&p.key).ok_or("position without a pool")?.0;
        for name in [
            "slot0()",
            "feeGrowthGlobal0X128()",
            "feeGrowthGlobal1X128()",
        ] {
            calls.insert((pool, name, 0), ask(pool, name, &[]));
        }
        for tick in p.range {
            let word = I256::try_from(tick)
                .map_err(|_| Failure::Invalid)?
                .to_be_bytes();
            calls.insert(
                (pool, "ticks(int24)", tick),
                ask(pool, "ticks(int24)", &[word]),
            );
        }
    }
    let (keys, calls): (Vec<_>, Vec<_>) = calls.into_iter().unzip();
    let answers = source.pinned(&calls, limits, tip)?;
    let answers = keys.into_iter().zip(answers).collect::<BTreeMap<_, _>>();
    positions
        .iter()
        .map(|(_, p, _)| {
            let int = |n: U256| Int::from_bytes_be(Int::from(1).sign(), &n.to_be_bytes::<32>());
            let owed = p.owed.map(int);
            if p.liquidity.is_zero() {
                return Ok(owed);
            }
            let pool = pools.get(&p.key).ok_or("position without a pool")?.0;
            let word = |name, tick, i: usize| -> Result<U256> {
                answers
                    .get(&(pool, name, tick))
                    .and_then(|a| a.as_deref()?.get(i * 32..(i + 1) * 32)?.try_into().ok())
                    .map(U256::from_be_bytes::<32>)
                    .ok_or_else(|| Failure::Invalid.into())
            };
            let tick = i32::try_from(I256::from_raw(word("slot0()", 0, 1)?))
                .map_err(|_| Failure::Invalid)?;
            let mut out = owed;
            for (i, name) in ["feeGrowthGlobal0X128()", "feeGrowthGlobal1X128()"]
                .into_iter()
                .enumerate()
            {
                // Slipstream inserts stakedLiquidityNet before the two growth counters.
                let offset = if manager.slipstream() { 3 } else { 2 };
                let [low, high] = p
                    .range
                    .map(|end| word("ticks(int24)", end, offset + i).map(int));
                out[i] += v3::fees(
                    &int(p.liquidity),
                    tick,
                    p.range,
                    &int(word(name, 0, 0)?),
                    [&low?, &high?],
                    &int(p.growth[i]),
                );
            }
            Ok(out)
        })
        .collect()
}

/// The factory names each pool, so a pool found this way is as trusted as one whose creation was seen.
fn pools<E: Endpoint>(
    source: &mut Source<E>,
    manager: &Manager,
    keys: BTreeSet<Key>,
    limits: Limits,
    tip: Block,
) -> Result<BTreeMap<Key, (Address, i32)>> {
    let mut calls = vec![];
    let slipstream = manager.slipstream();
    for &(a, b, key) in &keys {
        let word = small(key as usize);
        let signature = if slipstream {
            if !(1..=0x7fffff).contains(&key) {
                return Err(Failure::Invalid.into());
            }
            "getPool(address,address,int24)"
        } else {
            "getPool(address,address,uint24)"
        };
        calls.push(ask(
            manager.factory,
            signature,
            &[a.into_word().0, b.into_word().0, word],
        ));
        if !slipstream {
            calls.push(ask(
                manager.factory,
                "feeAmountTickSpacing(uint24)",
                &[word],
            ));
        }
    }
    let answers = source.pinned(&calls, limits, tip)?;
    keys.into_iter()
        .zip(answers.chunks_exact(if slipstream { 1 } else { 2 }))
        .map(|(key, answer)| {
            let pool = address(word(&answer[0])?).filter(|a| !a.is_zero());
            let spacing = if slipstream {
                Some(key.2 as i32)
            } else {
                i32::try_from(I256::from_be_bytes(word(&answer[1])?))
                    .ok()
                    .filter(|s| *s > 0)
            };
            pool.zip(spacing)
                .map(|found| (key, found))
                .ok_or_else(|| Failure::Invalid.into())
        })
        .collect()
}

async fn register(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chain: i16,
    manager: &Manager,
    pools: &BTreeMap<Key, (Address, i32)>,
    tip: Block,
) -> Result<BTreeSet<Address>> {
    let known: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT pool_ref FROM market.pools WHERE deployment_id=$1
         AND pool_ref IN (SELECT r::bytea FROM jsonb_array_elements_text($2::jsonb) r)",
    )
    .bind(manager.deployment)
    .bind(
        pools
            .values()
            .map(|(pool, _)| json!(bytes(pool.as_slice())))
            .collect::<Value>()
            .to_string(),
    )
    .fetch_all(&mut **tx)
    .await?;
    let rows = pools
        .iter()
        .filter(|(_, (pool, _))| !known.iter().any(|k| k == pool.as_slice()))
        .map(|((a, b, fee), (pool, spacing))| {
            json!({"emitter":bytes(manager.factory.as_slice()),"pair":manager.pair,"pool_ref":bytes(pool.as_slice()),
                "t0":bytes(a.as_slice()),"t1":bytes(b.as_slice()),"tick_spacing":spacing,"fee_ppb":(!manager.slipstream()).then(||u64::from(*fee)*1000),
                "height":tip.height,"hash":hex::encode_prefixed(tip.hash),"listed":true})
        })
        .collect::<Vec<_>>();
    register_rows(tx, chain, rows)
        .await?
        .into_iter()
        .map(account)
        .collect()
}

async fn register_rows(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    chain: i16,
    rows: Vec<Value>,
) -> Result<BTreeSet<Vec<u8>>> {
    if rows.is_empty() {
        return Ok(BTreeSet::new());
    }
    let accepted: String = sqlx::query_scalar(include_str!("store/deployments.sql"))
        .bind(chain)
        .bind(Value::Array(rows).to_string())
        .fetch_one(&mut **tx)
        .await?;
    let (_, refused) = store::persist(tx, chain, &accepted).await?;
    Ok(refused.into_iter().collect())
}

#[cfg(test)]
mod tests;
