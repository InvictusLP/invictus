use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::swaps::{Pool, Swap, Transaction, extract};
use serde::Deserialize;

#[derive(Deserialize)]
struct Expected {
    swaps: Vec<Swap>,
    refused: Vec<Refusal>,
}
#[derive(Deserialize)]
struct Refusal {
    reason: String,
}
#[derive(Deserialize)]
struct Vector {
    index: usize,
    pool: Pool,
    normal: Expected,
    failed: Expected,
    truncated: Option<Expected>,
    short: Option<Expected>,
}

#[test]
fn recorded_transactions_match_typescript() {
    let txs: Vec<Transaction> = sonic_rs::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let vectors: Vec<Vector> = sonic_rs::from_str(include_str!("fixtures/swaps.json")).unwrap();
    assert_eq!(vectors.len(), txs.len());
    for v in vectors {
        let mut tx = txs[v.index].clone();
        assert!(v.pool.valid());
        assert!(v.normal.refused.is_empty());
        assert_eq!(extract(&v.pool, &tx), Ok(v.normal.swaps));
        tx.failed = true;
        assert_eq!(extract(&v.pool, &tx), Ok(v.failed.swaps));
        tx.failed = false;
        if let (Some(truncated), Some(short)) = (v.truncated, v.short) {
            tx.logs.as_mut().unwrap().push("Log truncated".into());
            assert_eq!(
                extract(&v.pool, &tx),
                Err(truncated.refused[0].reason.clone())
            );
            let logs = tx.logs.as_mut().unwrap();
            logs.pop();
            for line in logs {
                if let Some(encoded) = line.strip_prefix("Program data: ") {
                    let mut data = STANDARD.decode(encoded).unwrap();
                    data.pop();
                    *line = format!("Program data: {}", STANDARD.encode(data));
                }
            }
            assert_eq!(extract(&v.pool, &tx), Err(short.refused[0].reason.clone()));
        }
    }
}

#[test]
fn pinned_idls_and_generated_code_match() {
    assert!(
        std::process::Command::new("bash")
            .args(["regenerate.sh", "--fingerprints"])
            .status()
            .unwrap()
            .success()
    );
}
