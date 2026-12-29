#[path = "sim/driver.rs"]
mod driver;
#[path = "sim/invariants.rs"]
mod invariants;
#[path = "sim/world.rs"]
mod world;
use driver::Sim;

#[test]
fn scenarios() {
    let mut count = 0;
    for line in include_str!("fixtures/simulator.txt").lines() {
        let mut fields = line.split_whitespace();
        let case = fields.next().unwrap();
        let seed = fields.next().unwrap().parse().unwrap();
        let digest = fields.next().unwrap();
        let violations: usize = fields.next().unwrap().parse().unwrap();
        let halted: bool = fields.next().unwrap().parse().unwrap();
        let s = Sim::run(case, seed);
        let differences = s.check(case, seed);
        assert_eq!(differences, violations, "I2 {case} {seed}");
        assert_eq!(differences > 0, case == "unaudited");
        assert_eq!(s.halted(), halted, "{case} {seed}");
        assert_eq!(halted, case == "halted");
        assert_eq!(
            format!("{:#x}", alloy_primitives::keccak256(s.trace.as_bytes())),
            digest,
            "replay {case} {seed}: {}",
            s.trace
        );
        count += 1;
    }
    assert_eq!(count, 312);
}

#[test]
fn replay() {
    if let Ok(input) = std::env::var("INDEXER_REPLAY") {
        let (case, seed) = input
            .split_once('/')
            .unwrap_or_else(|| panic!("expected scenario/seed"));
        assert!(
            include_str!("fixtures/simulator.txt")
                .lines()
                .any(|line| line.split_whitespace().next() == Some(case)),
            "unknown scenario"
        );
        let seed = seed
            .parse::<u32>()
            .unwrap_or_else(|_| panic!("invalid seed"));
        let trace = Sim::run(case, seed).trace;
        println!("{trace}");
        assert_eq!(trace, Sim::run(case, seed).trace);
    }
    let a = Sim::run("normal", 7);
    assert_eq!(a.trace, Sim::run("normal", 7).trace);
    assert_ne!(a.trace, Sim::run("normal", 8).trace);
    for (case, events) in [
        (
            "normal",
            &["flush", "crash", "rollback", "rejected", "state"][..],
        ),
        ("frozen", &["pause", "takeover", "cas", "lease-lost"]),
        ("late", &["source-learnt", "audit-repair"]),
    ] {
        let traces = (1..=if case == "frozen" { 4 } else { 6 })
            .map(|seed| Sim::run(case, seed).trace)
            .collect::<Vec<_>>()
            .join("\n");
        for event in events {
            assert!(
                traces.contains(&format!(r#""event":"{event}""#)),
                "{case} {event}"
            );
        }
    }
    let quiet = Sim::run("quiet", 1);
    assert!(quiet.trace.contains("audit-repair") && !quiet.trace.contains("\"cas\""));
}
