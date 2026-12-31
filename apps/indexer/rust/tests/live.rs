use invictus_indexer::{
    batch::*,
    candles::{BinStep, Scale, fold, price_text},
    follow::{Span, next},
};
use invictus_protocols::Int;
use serde_json::{Value, json};
use std::collections::BTreeMap;

fn vectors() -> Value {
    serde_json::from_str(include_str!("fixtures/live.json")).unwrap()
}

#[test]
fn plan() {
    let v = vectors();
    for case in v["ranges"].as_array().unwrap() {
        let got = next(
            case["checkpoint"].as_u64(),
            case["head"].as_u64().unwrap(),
            2,
            5.try_into().unwrap(),
        );
        assert_eq!(json!(got), case["range"]);
    }
    for case in v["spans"].as_array().unwrap() {
        let n = case[0].as_u64().unwrap();
        let mut span = Span::new(n, n).unwrap();
        span.observed(true, 2);
        assert_eq!(span.get(), case[1]);
        let mut span = Span::new(10, 10).unwrap();
        while span.get() > n {
            span.observed(true, 2);
        }
        span.observed(false, 2);
        assert_eq!(span.get(), case[2]);
    }
    assert!(Span::new(0, 10).is_err());
    assert!(Span::new(11, 10).is_err());
}
fn event<T>(i: u32, data: T) -> Event<T> {
    Event {
        pool: "7".into(),
        at: Position {
            height: 100,
            index: i,
            block_hash: [1; 32],
            tx: [2; 32],
            tx_index: 1,
            time_ms: (59 + u64::from(i)) * 1000,
        },
        data,
    }
}
#[test]
fn prices_and_buckets() {
    let swaps = [2, 0, 1, 3].map(|i| {
        let mut after = Draft::default();
        match i % 3 {
            0 => after.reserves = Some([3.into(), 1.into()]),
            1 => after.sqrt_price = Some(Int::from(1) << 96),
            _ => after.active_bin = Some(8388609),
        }
        event(
            i,
            Swap {
                amounts: [(Int::from(1) << 100) + i, (-3).into()],
                sender: Default::default(),
                fee_ppb: None,
                after,
            },
        )
    });
    let scale = Scale {
        decimals: [6, 18],
        bin_step: Some(BinStep::Offset(10)),
        by_amounts: false,
    };
    assert!(fold(&swaps, |_| None).unwrap().is_empty());
    let got = fold(&swaps, |_| Some(scale)).unwrap();
    let v = vectors();
    let rows = v["rows"].as_array().unwrap();
    assert_eq!(got.len(), rows.len());
    for row in rows {
        let bucket = if row["bucket"] == "1970-01-01T00:01:00.000Z" {
            60
        } else {
            0
        };
        let c = got
            .iter()
            .find(|((pool, interval, t), _)| {
                row["pool_id"] == *pool && row["resolution"] == *interval && bucket == *t
            })
            .unwrap()
            .1;
        for (key, price) in [
            ("open", &c.open),
            ("close", &c.close),
            ("high", &c.high),
            ("low", &c.low),
        ] {
            assert_eq!(price_text(price).unwrap(), row[key]);
        }
        assert_eq!(c.volume[0].to_string(), row["volume0"]);
        assert_eq!(c.volume[1].to_string(), row["volume1"]);
        assert_eq!(c.trades, row["trades"]);
    }
}
#[test]
fn ordered_dispatch() {
    let create = event(
        0,
        Action::Register(Box::new(Registration {
            tokens: [Currency::Native, Currency::Token([1; 20].into())],
            tick_spacing: Some(1),
            hook: None,
            initial: Draft::default(),
        })),
    );
    let init = event(
        1,
        Action::Initialize(Tick {
            sqrt_price: Int::from(1) << 96,
            tick: 0,
            liquidity: 0.into(),
        }),
    );
    let change = |i, upper, n: i32| {
        event(
            i,
            Action::Liquidity(Change {
                lower: -1,
                upper,
                delta: n.into(),
            }),
        )
    };
    assert!(transform(BTreeMap::new(), vec![init.clone()]).is_err());
    assert!(transform(BTreeMap::new(), vec![create.clone(), create.clone()]).is_err());
    let b = transform(
        BTreeMap::new(),
        vec![
            change(4, 1, 0),
            change(3, 0, -3),
            init,
            change(2, 1, 7),
            create,
        ],
    )
    .unwrap();
    assert_eq!(b.liquidity.len(), 2);
    assert_eq!(b.touched["7"].0.index, 4);
    assert_eq!(b.touched["7"].1.liquidity, Some(7.into()));
}
