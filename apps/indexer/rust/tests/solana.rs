use invictus_indexer::{
    solana::{Finalized, Signature, scan},
    swaps::{Pool, Swap, Transaction},
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Vector {
    pool: Pool,
    index: usize,
    normal: Normal,
}
#[derive(Deserialize)]
struct Normal {
    swaps: Vec<Swap>,
}
struct Fake {
    tx: Transaction,
    missing: bool,
}
impl Finalized for Fake {
    fn signatures(
        &mut self,
        _: &str,
        before: Option<&str>,
        _: usize,
        _: Option<u64>,
    ) -> Result<Vec<Signature>, String> {
        let id = if before.is_some() {
            "old".to_string()
        } else {
            self.tx.signature.clone()
        };
        Ok(vec![Signature {
            id,
            slot: self.tx.slot,
            failed: false,
        }])
    }
    fn transaction(
        &mut self,
        _: &Pool,
        _: &Signature,
    ) -> Result<Option<(Transaction, Option<u64>)>, String> {
        Ok(Some((self.tx.clone(), None)))
    }
    fn block(&mut self, _: u64) -> Result<Option<([u8; 32], Option<u64>)>, String> {
        Ok((!self.missing).then_some(([7; 32], Some(100))))
    }
}
#[test]
fn poll_recorded_transactions() {
    let txs: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let vectors: Vec<Vector> = serde_json::from_str(include_str!("fixtures/swaps.json")).unwrap();
    let one = 1.try_into().unwrap();
    let two = 2.try_into().unwrap();
    for v in vectors {
        let mut rpc = Fake {
            tx: txs[v.index].clone(),
            missing: false,
        };
        let gap = scan(&v.pool, Some("missing"), None, one, two, &mut rpc).unwrap();
        assert!(gap.gap && gap.advance.is_none() && gap.swaps.is_empty());
        let ok = scan(&v.pool, Some("old"), None, one, two, &mut rpc).unwrap();
        assert_eq!(ok.advance.unwrap().id, rpc.tx.signature);
        if !v.normal.swaps.is_empty() {
            rpc.missing = true;
            let pending = scan(&v.pool, None, None, one, two, &mut rpc).unwrap();
            assert!(pending.pending && pending.advance.is_none() && pending.swaps.is_empty());
        }
        assert_eq!(
            ok.swaps
                .into_iter()
                .map(|(s, hash, ms)| {
                    assert_eq!(hash, [7; 32]);
                    assert_eq!(ms, 100000);
                    s
                })
                .collect::<Vec<_>>(),
            v.normal.swaps
        );
    }
}
