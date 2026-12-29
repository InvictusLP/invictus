use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_indexer::solana::{Account, depth::*};
use serde_json::Value;
use std::num::NonZeroUsize;

fn account(v: &Value) -> Account {
    Account {
        lamports: 1,
        owner: v["owner"].as_str().unwrap().to_owned(),
        data: STANDARD.decode(v["data"].as_str().unwrap()).unwrap(),
    }
}
struct Rpc {
    extension: Option<Account>,
    orders: bool,
    batches: Vec<usize>,
}
impl Arrays for Rpc {
    fn read(
        &mut self,
        program: &str,
        seeds: &[Seed],
    ) -> Result<Vec<Option<Account>>, &'static str> {
        self.batches.push(seeds.len());
        assert!(seeds.len() <= 100);
        Ok(seeds
            .iter()
            .map(|s| {
                let mut data;
                match s.prefix {
                    b"bitmap" => return None,
                    b"pool_tick_array_bitmap_extension" => return self.extension.clone(),
                    b"tick_array" => {
                        data = vec![0; 10240];
                        data[..8].copy_from_slice(&[192, 155, 85, 205, 49, 249, 129, 42]);
                        data[8..40].copy_from_slice(&s.pool);
                        let n = i32::from_be_bytes(s.index.as_slice().try_into().unwrap())
                            .to_le_bytes();
                        data[40..44].copy_from_slice(&n);
                        data[44..48].copy_from_slice(&n);
                        data[48..64].copy_from_slice(&1000i128.to_le_bytes());
                        data[64..80].copy_from_slice(&1000u128.to_le_bytes());
                        data[168] = u8::from(self.orders);
                    }
                    b"bin_array" => {
                        data = vec![0; 10136];
                        data[..8].copy_from_slice(&[92, 142, 92, 220, 5, 148, 70, 181]);
                        data[8..16].copy_from_slice(&s.index);
                        data[24..56].copy_from_slice(&s.pool);
                        data[56] = 7;
                        data[64] = 9;
                        data[168] = u8::from(self.orders);
                    }
                    _ => panic!("unknown seed"),
                }
                Some(Account {
                    lamports: 1,
                    owner: program.to_owned(),
                    data,
                })
            })
            .collect())
    }
}
#[test]
fn arrays_and_limits() {
    let fixtures: Vec<Value> = serde_json::from_str(include_str!("fixtures/depth.txt")).unwrap();
    assert_eq!(fixtures.len(), 2);
    let extension: Value = serde_json::from_str(include_str!(
        "../../../../packages/protocols/tests/fixtures/raydium-clmm-bitmap-extension.json"
    ))
    .unwrap();
    let clmm: Value = serde_json::from_str(include_str!(
        "../../../../packages/protocols/tests/fixtures/raydium-clmm-pool.json"
    ))
    .unwrap();
    let dlmm: Value = serde_json::from_str(include_str!(
        "../../../../packages/protocols/tests/fixtures/meteora-dlmm-lbpair.json"
    ))
    .unwrap();
    for (v, (data, key, ext)) in fixtures.into_iter().zip([
        (&clmm, &extension["pool"], Some(account(&extension))),
        (&dlmm, &dlmm["key"], None),
    ]) {
        let pool = account(data);
        let targets = [Target {
            key: key.as_str().unwrap(),
            pool_id: 7,
            slot: 123,
            account: &pool,
        }];
        let mut rpc = Rpc {
            extension: ext,
            orders: false,
            batches: vec![],
        };
        let mut refresh = Refresh::default();
        let interval = 60000.try_into().unwrap();
        let max = NonZeroUsize::new(1000).unwrap();
        let first = refresh
            .refresh(&targets, 0, interval, max, &mut rpc)
            .unwrap();
        assert_eq!(first[0].row()["state"], "exact");
        assert_eq!(first[0].row()["points"], v["points"]);
        assert_eq!(
            rpc.batches.iter().sum::<usize>(),
            v["points"].as_array().unwrap().len() + 1
        );
        assert!(
            refresh
                .refresh(&targets, 1, interval, max, &mut rpc)
                .unwrap()
                .is_empty()
        );
        rpc.orders = true;
        let failed = refresh
            .refresh(&targets, 60000, interval, max, &mut rpc)
            .unwrap();
        assert_eq!(failed[0].row()["reason"], "limit-orders");
        assert_eq!(failed[0].row()["points"], serde_json::json!([]));
        if v["points"].as_array().unwrap().len() > 1 {
            let capped = refresh
                .refresh(&targets, 120000, interval, 1.try_into().unwrap(), &mut rpc)
                .unwrap();
            assert_eq!(capped[0].row()["reason"], "too-many-arrays");
        }
    }
}
