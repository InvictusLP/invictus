use alloy_primitives::hex;
use invictus_indexer::{
    adapters::{Snapshot, decode},
    batch::{Draft, Position, transform},
    evm::Log,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
#[test]
fn swaps_by_family() {
    let mut pairs = std::collections::BTreeSet::new();
    for line in include_str!("fixtures/adapters.txt").lines() {
        let row: Value = serde_json::from_str(line).unwrap();
        let pair = row["pair"].as_str().unwrap();
        let chain = row["chain"].as_str().unwrap();
        assert!(pairs.insert((chain.to_string(), pair.to_string())));
        let pool = row["pool"].as_str().unwrap();
        let emitter = pool[..42].parse().unwrap();
        let topics: Vec<[u8; 32]> = row["topics"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| hex::decode_to_array(s.as_str().unwrap()).unwrap())
            .collect();
        let plan = invictus_indexer::evm::plan(chain).unwrap();
        assert!(plan.pairs.contains(pair));
        assert!(plan.live.contains(&topics[0]));
        assert!(plan.audit.contains(&topics[0]));
        let log = Log {
            emitter,
            topics,
            data: hex::decode(row["data"].as_str().unwrap()).unwrap(),
            at: Position {
                height: 1,
                index: 0,
                tx_index: 0,
                time_ms: 1000,
                tx: [2; 32],
                block_hash: [1; 32],
            },
        };
        let source = Snapshot::from([(emitter, row["contract"].as_str().unwrap().to_owned())]);
        let decoded = decode(source, vec![log], &BTreeMap::new()).unwrap();
        assert!(decoded.quarantine.is_empty(), "{pair}");
        let mut d = Draft::default();
        if pair.ends_with("/v2") {
            d.reserves = Some([31.into(), 19.into()]);
        }
        if row["bin"].is_number() {
            d.bin_step = Some(10);
        }
        let b = transform(BTreeMap::from([(pool.to_string(), d)]), decoded.events).unwrap();
        assert_eq!(b.swaps.len(), 1, "{pair}");
        let s = &b.swaps[0].data;
        assert_eq!(row["amount0"], s.amounts[0].to_string(), "{pair}");
        assert_eq!(row["amount1"], s.amounts[1].to_string(), "{pair}");
        assert_eq!(
            row["fee"],
            json!(s.fee_ppb.map(|n| n.to_string())),
            "{pair}"
        );
        assert_eq!(row["tick"], json!(s.after.tick), "{pair}");
        assert_eq!(row["bin"], json!(s.after.active_bin), "{pair}");
    }
    assert_eq!(pairs.len(), 29);
}
#[path = "sim/events.rs"]
mod events;
#[test]
fn every_non_swap_handler() {
    let mut handlers = std::collections::BTreeSet::new();
    let mut pairs = 0;
    for (row, _, _) in events::groups() {
        pairs += 1;
        for e in row["logs"].as_array().unwrap() {
            handlers.insert(format!("{}:{}", row["pair"], e["handler"]));
        }
    }
    assert_eq!(pairs, 29);
    assert_eq!(handlers.len(), 29);
}
