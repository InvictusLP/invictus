use invictus_indexer::{
    audit::{Queue, Range},
    fork::{Block, Committed},
    runtime::{Feed, Halt, Signal::*, State},
};
use serde_json::{Value, json};
fn vectors() -> Value {
    serde_json::from_str(include_str!("fixtures/control.txt")).unwrap()
}
#[test]
fn overflow_and_lag() {
    let mut q = Queue::new(2.try_into().unwrap());
    let mut trace = vec![];
    for (from, to, mode) in [
        (1, 2, "a"),
        (3, 5, "a"),
        (6, 7, "b"),
        (9, 10, "a"),
        (11, 12, "a"),
        (13, 14, "a"),
    ] {
        trace.push(json!(q.push(Range {
            from,
            to,
            mode: mode.into()
        })));
    }
    q.restore(Range {
        from: 0,
        to: 0,
        mode: "b".into(),
    });
    trace.push(json!(q.oldest()));
    for (head, lag, span) in [(12, 1, 5), (16, 2, 3), (16, 2, 5)] {
        trace.push(json!(q.take(
            head,
            lag,
            u64::try_from(span).unwrap().try_into().unwrap()
        )))
    }
    while let Some(r) = q.recheck(3.try_into().unwrap()) {
        trace.push(json!(r))
    }
    assert_eq!(json!(trace), vectors()["audit"]);
}
#[test]
fn reorg() {
    let mut c = Committed::new(99.try_into().unwrap());
    for height in 0..=100 {
        c.record(Block {
            height,
            hash: [height as u8; 32],
        })
        .unwrap();
    }
    for row in vectors()["forks"].as_array().unwrap() {
        let depth = row[0].as_u64().unwrap();
        let mut rounds = 0;
        let fork = c
            .find(|heights| {
                rounds += 1;
                Ok(heights
                    .iter()
                    .copied()
                    .filter(|h| *h <= 100 - depth)
                    .map(|h| (h, [h as u8; 32]))
                    .collect())
            })
            .unwrap();
        assert_eq!(json!([depth, fork.map(|b| b.height), rounds]), *row);
    }
    assert!(c.find(|_| Ok([(100, [100; 32])].into())).is_err());
    c.truncate(97);
    assert!(
        c.record(Block {
            height: 96,
            hash: [96; 32]
        })
        .is_err()
    );
}
#[test]
fn lifecycle() {
    let mut s = State::default();
    let trace = [
        Loaded,
        Lag(4),
        Lag(3),
        Feed(Feed::Fresh),
        Lag(8),
        Lag(9),
        Feed(Feed::Stale),
        Lag(0),
        Halt(Halt::HeadStopped),
        HeadMoved,
        Halt(Halt::ForkTooDeep),
        Halt(Halt::CrashLoop),
        LeaseLost,
        Shutdown,
        Loaded,
    ]
    .map(|signal| {
        s.apply(signal, 4);
        s
    });
    assert_eq!(json!(trace), vectors()["states"]);
}
#[test]
fn refuse_all_requested_chains() {
    let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_invictus-indexer"));
    let defaults = cmd.env_clear().output().unwrap();
    assert!(!defaults.status.success());
    assert_eq!(
        String::from_utf8(defaults.stderr)
            .unwrap()
            .matches(" refused:")
            .count(),
        6
    );
    let mixed = cmd
        .env(
            "INDEXER_CHAINS",
            "eip155:8453, solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        )
        .output()
        .unwrap();
    assert!(!mixed.status.success());
    assert_eq!(
        String::from_utf8(mixed.stderr)
            .unwrap()
            .matches(" refused:")
            .count(),
        2
    );
}

#[cfg(feature = "live-store")]
#[test]
fn live_startup_rejects_unknown_chains_and_redacts_endpoint_errors() {
    let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_invictus-indexer-live"));
    cmd.env_clear()
        .env("INVICTUS_ENV", "local")
        .env("DATABASE_URL", "postgres://localhost/indexer")
        .env(
            "RPC_ETHEREUM_PRIMARY",
            "http://invalid.invalid/private-path",
        );
    for (chains, reason) in [
        ("eip155:1,eip155:2", "invalid INDEXER_CHAINS"),
        ("eip155:1", "invalid RPC configuration"),
    ] {
        let result = cmd.env("INDEXER_CHAINS", chains).output().unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        assert_eq!(
            String::from_utf8(result.stderr).unwrap().trim(),
            format!("indexer stopped: {reason}")
        );
    }
}
