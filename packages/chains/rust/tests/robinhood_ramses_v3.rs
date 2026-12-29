//! Detached Robinhood archived lifecycle regression. Not receipt-root or finality evidence.
use alloy_primitives::{Address, B256, hex};
use alloy_sol_types::{SolEvent, sol};
use serde_json::Value;

sol! {
  event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool);
  event Initialize(uint160 sqrtPriceX96, int24 tick);
  event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1,
             uint160 sqrtPriceX96, uint128 liquidity, int24 tick);
}
const MAINNET: &str = "eip155:4663";
const FACTORY: &str = "0xe0c4ceb92d08ca985bb70fe0a22feb121a9854a8";
const ARCHIVE: &str = include_str!("fixtures/ramses-v3-logs.json");

fn address(v: &Value) -> Option<Address> {
    v.as_str()?.parse().ok()
}
fn number(v: &Value) -> Option<(u64, u64)> {
    Some((v["blockNumber"].as_u64()?, v["logIndex"].as_u64()?))
}
fn hash(v: &Value) -> Option<B256> {
    v.as_str()?.parse().ok()
}
fn decode<E: SolEvent>(entry: &Value, words: usize, indexed: usize) -> Option<E> {
    let log = &entry["log"];
    let data = hex::decode(log["data"].as_str()?.strip_prefix("0x")?).ok()?;
    let topics = log["topics"]
        .as_array()?
        .iter()
        .map(hash)
        .collect::<Option<Vec<_>>>()?;
    if data.len() != 32 * words || topics.len() != 1 + indexed || topics[0] != E::SIGNATURE_HASH {
        return None;
    }
    E::decode_raw_log_validate(topics, &data).ok()
}
fn scope(rows: &[Value]) -> Option<(PoolCreated, Initialize)> {
    if rows
        .iter()
        .any(|row| row["chain"].as_str() != Some(MAINNET))
    {
        return None;
    }
    let created = rows.first()?;
    let init = rows.get(1)?;
    if created["event"].as_str()? != "PoolCreated"
        || init["event"].as_str()? != "Initialize"
        || address(&created["log"]["address"])? != FACTORY.parse::<Address>().ok()?
    {
        return None;
    }
    let pool_created = decode::<PoolCreated>(created, 2, 3)?;
    let pool_init = decode::<Initialize>(init, 2, 0)?;
    let (create_height, create_index) = number(&created["log"])?;
    let (init_height, init_index) = number(&init["log"])?;
    if pool_created.pool.is_zero()
        || pool_created.token0 >= pool_created.token1
        || pool_created.tickSpacing.to_string().parse::<i32>().ok()? <= 0
        || pool_init.sqrtPriceX96.is_zero()
        || init_height != create_height
        || init_index != create_index.checked_add(1)?
        || hash(&created["log"]["transactionHash"])? != hash(&init["log"]["transactionHash"])?
    {
        return None;
    }
    let mut previous = (create_height, create_index);
    for row in rows.iter().skip(1) {
        let log = &row["log"];
        let here = number(log)?;
        if here <= previous
            || address(&log["address"])? != pool_created.pool
            || hash(&log["transactionHash"])?.is_zero()
        {
            return None;
        }
        previous = here;
    }
    Some((pool_created, pool_init))
}
fn load() -> Vec<Value> {
    serde_json::from_str(ARCHIVE).unwrap()
}
fn text<'a>(args: &'a Value, key: &str) -> &'a str {
    args[key].as_str().unwrap()
}

#[test]
fn factory_created_pool_and_same_transaction_initialization_match_five_archived_swaps() {
    let rows = load();
    let (created, init) =
        scope(&rows).expect("fixture isn't one registered deployment's ordered lifecycle");
    let names = &rows[0]["args"];
    assert_eq!(created.token0, address(&names["side0"]).unwrap());
    assert_eq!(created.token1, address(&names["side1"]).unwrap());
    assert_eq!(created.pool, address(&names["pool"]).unwrap());
    assert_eq!(created.fee.to_string(), text(names, "fee"));
    assert_eq!(created.tickSpacing.to_string(), text(names, "tickSpacing"));
    assert_eq!(number(&rows[0]["log"]), Some((33_341_300, 0)));
    assert_eq!(
        init.sqrtPriceX96.to_string(),
        text(&rows[1]["args"], "sqrtPriceX96")
    );
    assert_eq!(init.tick.to_string(), text(&rows[1]["args"], "tick"));
    let swaps = rows
        .iter()
        .filter(|r| r["event"] == "Swap")
        .collect::<Vec<_>>();
    assert_eq!(swaps.len(), 5);
    assert_eq!(number(&swaps[0]["log"]), Some((33_345_272, 55)));
    assert_eq!(number(&swaps[4]["log"]), Some((33_349_561, 7)));
    for row in swaps {
        let a = &row["args"];
        let e = decode::<Swap>(row, 5, 2).unwrap();
        assert_eq!(e.sender, address(&a["sender"]).unwrap());
        assert_eq!(e.recipient, address(&a["recipient"]).unwrap());
        assert_eq!(e.amount0.to_string(), text(a, "amount0"));
        assert_eq!(e.amount1.to_string(), text(a, "amount1"));
        assert_eq!(e.sqrtPriceX96.to_string(), text(a, "sqrtPriceX96"));
        assert_eq!(e.liquidity.to_string(), text(a, "liquidity"));
        assert_eq!(e.tick.to_string(), text(a, "tick"));
        assert!(!e.sqrtPriceX96.is_zero());
    }
}

#[test]
fn another_chain_factory_pool_or_initialization_transaction_cannot_reuse_archive_scope() {
    let rows = load();
    let mut wrong = rows.clone();
    wrong[0]["chain"] = Value::from("eip155:5042");
    assert!(scope(&wrong).is_none());

    let mut wrong = rows.clone();
    wrong[0]["log"]["address"] = rows[1]["log"]["address"].clone();
    assert!(scope(&wrong).is_none());

    let mut wrong = rows.clone();
    wrong[4]["log"]["address"] = rows[0]["log"]["address"].clone();
    assert!(scope(&wrong).is_none());

    let mut wrong = rows.clone();
    wrong[1]["log"]["transactionHash"] = rows[4]["log"]["transactionHash"].clone();
    assert!(scope(&wrong).is_none());
}

#[test]
fn duplicate_positions_truncated_payloads_and_noncanonical_ticks_fail() {
    let rows = load();
    let mut duplicate = rows.clone();
    duplicate[5]["log"]["logIndex"] = rows[4]["log"]["logIndex"].clone();
    duplicate[5]["log"]["blockNumber"] = rows[4]["log"]["blockNumber"].clone();
    assert!(scope(&duplicate).is_none());

    let mut trunc = rows[4].clone();
    let data = trunc["log"]["data"].as_str().unwrap();
    trunc["log"]["data"] = Value::from(&data[..data.len() - 2]);
    assert!(decode::<Swap>(&trunc, 5, 2).is_none());

    let mut bad_pad = rows[4].clone();
    let data = bad_pad["log"]["data"].as_str().unwrap();
    // Negative int24 in final word requires all preceding padding bits set.
    let last_word = 2 + 4 * 64;
    bad_pad["log"]["data"] = Value::from(format!(
        "{}00{}",
        &data[..last_word],
        &data[last_word + 2..]
    ));
    assert!(decode::<Swap>(&bad_pad, 5, 2).is_none());
}
