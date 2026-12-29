use alloy_primitives::{Address, hex};
use invictus_indexer::{
    adapters::{DecodedBatch, decode},
    batch::{Batch, Position, transform},
    evm::{Log, plan},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub fn groups() -> impl Iterator<Item = (Value, DecodedBatch, Batch)> {
    include_str!("../fixtures/events.txt")
        .lines()
        .enumerate()
        .map(|(i, line)| group(i, line))
}

fn group(i: usize, line: &str) -> (Value, DecodedBatch, Batch) {
    let row: Value = serde_json::from_str(line).unwrap();
    let chain = row["chain"].as_str().unwrap();
    let pair = row["pair"].as_str().unwrap();
    let pool = row["pool"].as_str().unwrap();
    let plan = plan(chain).unwrap();
    let curves = if pair == "ramses/v2" {
        BTreeMap::from([(pool.parse::<Address>().unwrap(), false)])
    } else {
        BTreeMap::new()
    };
    let mut logs = Vec::new();
    let mut last = None;
    for (j, event) in row["logs"].as_array().unwrap().iter().enumerate() {
        let topics: Vec<[u8; 32]> = event["topics"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| hex::decode_to_array(s.as_str().unwrap()).unwrap())
            .collect();
        assert!(plan.live.contains(&topics[0]) && !plan.audit.contains(&topics[0]));
        let mut hash = [0; 32];
        hash[31] = 1;
        let mut tx = [0; 32];
        tx[31] = 2;
        logs.push(Log {
            emitter: event["address"].as_str().unwrap().parse().unwrap(),
            topics,
            data: hex::decode(event["data"].as_str().unwrap()).unwrap(),
            at: Position {
                height: i as u64 + 1,
                index: j as u32,
                tx_index: 0,
                time_ms: 1700000000000 + i as u64 * 1000,
                block_hash: hash,
                tx,
            },
        });

        let mut decoded = decode(plan.sources.clone(), logs.clone(), &curves).unwrap();
        assert!(
            decoded.unknown.is_empty() && decoded.quarantine.is_empty(),
            "{pair} {:?}",
            decoded.quarantine
        );
        assert_eq!(decoded.events.len(), j + 1, "{pair}");
        let batch = transform(BTreeMap::new(), std::mem::take(&mut decoded.events)).unwrap();
        let (_, draft) = batch.touched.get(pool).unwrap();
        let actual = json!({
           "sqrtPrice": draft.sqrt_price.as_ref().map(ToString::to_string),
           "tick": draft.tick,
           "liquidity": draft.liquidity.as_ref().map(ToString::to_string),
           "reserve0": draft.reserves.as_ref().map(|r|r[0].to_string()),
           "reserve1": draft.reserves.as_ref().map(|r|r[1].to_string()),
           "activeBinId": draft.active_bin,
           "binStep": draft.bin_step,
           "feePpb": draft.fee_ppb.map(|v|v.to_string()),
           "extra": draft.extra
        });
        assert_eq!(actual, event["draft"], "{pair} {}", event["handler"]);
        let changes = batch
            .liquidity
            .iter()
            .map(|l| json!([l.data.lower, l.data.upper, l.data.delta.to_string()]))
            .collect::<Vec<_>>();
        assert_eq!(json!(changes), event["liquidity"], "{pair}");
        let reserves = batch
            .reserves
            .iter()
            .map(|r| json!([r.data[0].to_string(), r.data[1].to_string()]))
            .collect::<Vec<_>>();
        assert_eq!(json!(reserves), event["reserves"], "{pair}");
        assert_eq!(batch.registered.len(), 1);
        assert_eq!(
            json!(batch.registered[0].data.tick_spacing),
            event["info"]["tickSpacing"]
        );
        last = Some((decoded, batch));
    }
    let (decoded, batch) = last.unwrap();
    (row, decoded, batch)
}
