use alloy_dyn_abi::DynSolValue as V;
use alloy_primitives::{I256, hex};
use invictus_carbon_events::evm::REGISTRY;
fn word(n: &str) -> String {
    hex::encode(n.parse::<I256>().unwrap().to_be_bytes::<32>())
}
fn value(v: &V) -> String {
    match v {
        V::Address(a) => format!("{a:?}"),
        V::Bool(b) => b.to_string(),
        V::Uint(n, _) => n.to_string(),
        V::Int(n, _) => n.to_string(),
        V::FixedBytes(b, _) => format!("{b:?}"),
        V::Array(a) | V::Tuple(a) => {
            format!("[{}]", a.iter().map(value).collect::<Vec<_>>().join(","))
        }
        _ => panic!("{v:?}"),
    }
}
#[test]
fn all_events() {
    let mut count = 0;
    for line in include_str!("fixtures/events.txt").lines() {
        let v: Vec<_> = line.split('|').collect();
        let c = REGISTRY
            .iter()
            .find(|(k, _)| *k == v[0])
            .unwrap_or_else(|| panic!("{line}"))
            .1;
        let e = c
            .events()
            .unwrap()
            .values()
            .find(|e| e.name == v[1])
            .unwrap();
        let mut topics = vec![format!("{:?}", e.selector())];
        topics.extend(
            v[2].split(',')
                .filter(|x| !x.is_empty())
                .map(|x| format!("0x{}", word(x))),
        );
        let topics = topics.iter().map(String::as_str).collect::<Vec<_>>();
        let data = format!(
            "0x{}",
            v[3].split(',')
                .filter(|x| !x.is_empty())
                .map(word)
                .collect::<String>()
        );
        let log = c
            .decode(&topics, &data)
            .unwrap_or_else(|e| panic!("{line}: {e}"));
        assert_eq!(log.name, v[1]);
        assert_eq!(
            log.args
                .iter()
                .map(|(k, x)| format!("{k}={}", value(x)))
                .collect::<Vec<_>>()
                .join(";"),
            v[4],
            "{line}"
        );
        assert_eq!(
            c.decode(&topics, &format!("{data}00")).unwrap_err(),
            "malformed-data"
        );
        count += 1;
    }
    assert_eq!(
        count,
        REGISTRY
            .iter()
            .map(|(_, c)| c.events().unwrap().len())
            .sum::<usize>()
    );
}
#[test]
fn failures() {
    for line in include_str!("fixtures/errors.txt").lines() {
        let v: Vec<_> = line.split('|').collect();
        let topics = v[0]
            .split(',')
            .filter(|x| !x.is_empty())
            .collect::<Vec<_>>();
        assert_eq!(
            invictus_carbon_events::uniswap::v3::POOL
                .decode(&topics, v[1])
                .unwrap_err(),
            v[2]
        );
    }
}
