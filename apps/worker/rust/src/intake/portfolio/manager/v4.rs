//! A v4 liquidity change settles both principal and fees. Core emits the liquidity delta,
//! so use the price at that event for principal and the change of checkpoint for fees.
use super::*;
use alloy_primitives::{I256, keccak256};
use invictus_protocols::{
    Int, tick,
    uniswap::{v3, v4::POOL_MANAGER},
};

#[derive(Deserialize)]
pub(super) struct Pool {
    pub(super) view: String,
    pub(super) manager: String,
    range: [i32; 2],
}

fn call(name: &str, params: &str) -> String {
    format!("0x{}{params}", hex::encode(&keccak256(name)[..4]))
}

fn checkpoint(due: &Due, pool: &Pool) -> Result<String, Error> {
    let [lo, hi] = pool.range.map(|t| {
        I256::try_from(t)
            .map(|v| hex::encode(v.to_be_bytes::<32>()))
            .map_err(|_| Error::InvalidConfig)
    });
    let args = format!(
        "{}{:0>64}{}{}{:0>64}",
        due.pool, due.contract, lo?, hi?, due.position_ref
    );
    Ok(call(
        "getPositionInfo(bytes32,address,int24,int24,bytes32)",
        &args,
    ))
}

fn decode(data: &[u8]) -> Result<(u128, [Int; 2]), Error> {
    let n = |w: &[u8]| Int::from_bytes_be(Int::from(1).sign(), w);
    if data.len() != 96 || data[..16] != [0; 16] {
        return Err(Error::NotReady);
    }
    Ok((
        u128::from_be_bytes(data[16..32].try_into().map_err(|_| Error::NotReady)?),
        [n(&data[32..64]), n(&data[64..])],
    ))
}

fn movement(
    before: &[u8],
    after: &[u8],
    delta: i128,
    range: [i32; 2],
    sqrt: Int,
) -> Result<ledger::Event, Error> {
    let (l, last) = decode(before)?;
    let (next, current) = decode(after)?;
    if l.checked_add_signed(delta) != Some(next) || sqrt <= Int::ZERO {
        return Err(Error::NotReady);
    }
    let [lo, hi] = range.map(tick::tick_to_sqrt_price);
    let (lo, hi) = (
        lo.map_err(|_| Error::NotReady)?,
        hi.map_err(|_| Error::NotReady)?,
    );
    if lo >= hi {
        return Err(Error::NotReady);
    }
    let mark = sqrt.clamp(lo.clone(), hi.clone());
    let amount = delta.unsigned_abs();
    let principal = [
        tick::amount0_delta(&mark, &hi, amount, delta > 0),
        tick::amount1_delta(&lo, &mark, amount, delta > 0),
    ];
    let [a, b] = principal.map(|n| n.map(|n| n.to_string()).map_err(|_| Error::NotReady));
    let fees = [0, 1].map(|i| v3::fees_since(&Int::from(l), &current[i], &last[i]).to_string());
    Ok(ledger::Event::ModifyLiquidity {
        delta: delta.to_string(),
        principal: [a?, b?],
        fees,
    })
}

pub(super) async fn history(
    due: &Due,
    pool: &Pool,
    streams: (
        &logs::Stream<'_>,
        &mut logs::Stream<'_>,
        &logs::Stream<'_>,
        &mut logs::Stream<'_>,
    ),
    market: &mut Market<'_>,
    end: i64,
    probes: usize,
) -> Result<History, Error> {
    let (stream, blocks, view, core) = streams;
    let state_call = checkpoint(due, pool)?;
    let owner = format!("{}{:0>64}", STATE[1], due.position_ref);
    let read = async |block| {
        let data = view
            .call(&state_call, block)
            .await?
            .ok_or(Error::NotReady)?;
        let account = stream.call(&owner, block).await?;
        match account {
            None if data.len() == 96 && decode(&data)?.0 == 0 => Ok(None),
            Some(a) if a.is_empty() && data.is_empty() => Ok(None),
            Some(a) if data.len() == 96 && a.len() == 32 && a[..12] == [0; 12] && a != [0; 32] => {
                Ok(Some([data, a].concat()))
            }
            _ => Err(Error::NotReady),
        }
    };
    let transfer = logs::topic(&POSITION_MANAGER, "Transfer")?;
    let modify = logs::topic(&POOL_MANAGER, "ModifyLiquidity")?;
    let swap = logs::topic(&POOL_MANAGER, "Swap")?;
    let price = call("getSlot0(bytes32)", &due.pool);
    let salt = format!("0x{:0>64}", due.position_ref);
    let sender = format!("0x{:0>64}", due.contract);
    let id = format!("0x{}", due.pool);
    let events = async |block: i64| {
        let transfers = blocks
            .pages(
                block,
                block,
                vec![json!([transfer]), Value::Null, Value::Null, json!([salt])],
            )
            .await?;
        let mut own = own(transfers, &due.position_ref)?;
        let changes = core
            .pages(
                block,
                block,
                vec![json!([modify]), Value::Null, json!([sender])],
            )
            .await?;
        let mut salts: BTreeMap<_, BTreeSet<_>> = BTreeMap::new();
        let mut change = None;
        for log in changes {
            let topics = log.topics.iter().map(String::as_str).collect::<Vec<_>>();
            let event = POOL_MANAGER
                .decode(&topics, &log.data)
                .map_err(|_| Error::NotReady)?;
            let key = event
                .args
                .get("salt")
                .and_then(|v| v.as_fixed_bytes())
                .ok_or(Error::NotReady)?
                .0;
            salts.entry(log.tx).or_default().insert(key.to_vec());
            if hex::encode(key) != salt[2..] {
                continue;
            }
            let signed = |k: &str| {
                event
                    .args
                    .get(k)
                    .and_then(|v| v.as_int())
                    .map(|n| n.0)
                    .ok_or(Error::NotReady)
            };
            // Two changes to one NFT in one block share endpoints. An intermediate
            // checkpoint is missing, so assigning fees to either change would be a guess.
            if change.is_some()
                || log.topics[1] != id
                || i32::try_from(signed("tickLower")?).ok() != Some(pool.range[0])
                || i32::try_from(signed("tickUpper")?).ok() != Some(pool.range[1])
            {
                return Err(Error::NotReady);
            }
            change = Some((
                log,
                i128::try_from(signed("liquidityDelta")?).map_err(|_| Error::NotReady)?,
            ));
        }
        if let Some((log, delta)) = change {
            let at = log.at.ok_or(Error::NotReady)?;
            let rates = market
                .rates(view, &price, &due.slugs[..ledger::GAS], block, at)
                .await?;
            let mut sqrt = rates.sqrt.parse::<Int>().map_err(|_| Error::NotReady)?;
            let swaps = core
                .pages(block, block, vec![json!([swap]), json!([id])])
                .await?;
            if swaps.iter().any(|s| s.idx > log.idx) {
                if let Some(prior) = swaps
                    .iter()
                    .filter(|s| s.idx < log.idx)
                    .max_by_key(|s| s.idx)
                {
                    let topics = prior.topics.iter().map(String::as_str).collect::<Vec<_>>();
                    let trade = POOL_MANAGER
                        .decode(&topics, &prior.data)
                        .map_err(|_| Error::NotReady)?;
                    sqrt = trade
                        .args
                        .get("sqrtPriceX96")
                        .and_then(|v| v.as_uint())
                        .ok_or(Error::NotReady)?
                        .0
                        .to_string()
                        .parse()
                        .map_err(|_| Error::NotReady)?;
                } else {
                    let slot = view.call(&price, block - 1).await?.ok_or(Error::NotReady)?;
                    sqrt = Int::from_bytes_be(
                        Int::from(1).sign(),
                        slot.get(..32).ok_or(Error::NotReady)?,
                    );
                }
            }
            let before = view
                .call(&state_call, block - 1)
                .await?
                .ok_or(Error::NotReady)?;
            let after = view
                .call(&state_call, block)
                .await?
                .ok_or(Error::NotReady)?;
            let event = movement(&before, &after, delta, pool.range, sqrt)?;
            let receipt = core.receipt(log.tx, block).await?;
            let coin = match &due.slugs[ledger::GAS] {
                Some(slug) => market.usd(slug, at).await?,
                None => None,
            };
            let gas = gas(
                &receipt,
                salts.get(&log.tx).ok_or(Error::NotReady)?.len(),
                coin.as_deref(),
                due.decimals[ledger::GAS],
            );
            own.push(ledger::Log {
                position_ref: due.position_ref.clone(),
                block,
                idx: log.idx,
                tx: hex::encode(log.tx),
                at_s: at,
                event,
                rates: Some(rates),
                gas,
            });
        }
        own.sort_by_key(|log| log.idx);
        Ok(own)
    };
    extend(due, end, probes, &read, events).await
}

#[test]
fn adding_rounds_up_withdrawing_rounds_down_and_fee_growth_wraps() {
    let q = U256::ONE.wrapping_shl(128);
    let data = |l, fee: U256| {
        [
            U256::from(l).to_be_bytes::<32>(),
            fee.to_be_bytes(),
            U256::ZERO.to_be_bytes(),
        ]
        .concat()
    };
    let before = data(10u128, U256::MAX);
    let after = data(11u128, q - U256::ONE);
    let event = movement(&before, &after, 1, [-60, 60], Int::from(1) << 96).unwrap();
    let ledger::Event::ModifyLiquidity {
        fees, principal, ..
    } = event
    else {
        panic!()
    };
    assert_eq!(fees, ["10", "0"]);
    assert_eq!(principal, ["1", "1"]);
    let event = movement(
        &after,
        &data(10u128, q - U256::ONE),
        -1,
        [-60, 60],
        Int::from(1) << 96,
    )
    .unwrap();
    let ledger::Event::ModifyLiquidity {
        fees, principal, ..
    } = event
    else {
        panic!()
    };
    assert_eq!(fees, ["0", "0"]);
    assert_eq!(principal, ["0", "0"]);
    assert!(movement(&before, &after, 2, [-60, 60], Int::from(1) << 96).is_err());
}
