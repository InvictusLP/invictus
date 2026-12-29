use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_indexer::solana::{Account, PoolRead, state};
use serde_json::{Value, json};
#[test]
fn account_rows() {
    let mut count = 0;
    for line in include_str!("fixtures/accounts.txt").lines() {
        let v: Value = serde_json::from_str(line).unwrap();
        let account = |a: &Value| Account {
            lamports: 0,
            owner: a["owner"].as_str().unwrap().to_owned(),
            data: STANDARD.decode(a["data"].as_str().unwrap()).unwrap(),
        };
        let pool = account(&v["pool"]);
        let vaults = v["vaults"]
            .as_array()
            .map(|a| [account(&a[0]), account(&a[1])]);
        let rate = |v: &Value| v.as_str().map(|s| s.parse().unwrap());
        let got = state(PoolRead {
            pool_id: 7,
            slot: 466547986,
            observed_ms: 1794096000000,
            account: &pool,
            vaults: vaults.as_ref().map(|a| a.each_ref()),
            trade_fee_rate: rate(&v["tradeFeeRate"]).or_else(|| rate(&v["rates"]["tradeFeeRate"])),
            creator_fee_rate: rate(&v["rates"]["creatorFeeRate"]),
        });
        let actual = match got {
            Ok(s) => json!({"ok":true,"row":s.row()}),
            Err(reason) => json!({"ok":false,"reason":reason}),
        };
        assert_eq!(actual, v["actual"], "account {count}");
        count += 1;
    }
    assert_eq!(count, 13);
}
