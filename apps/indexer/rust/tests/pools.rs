//! Swaps of a Uniswap v3 pool created long before the first block read. The
//! eight logs are recorded from Robinhood, blocks 149476606 to 149476705.
#[cfg(not(feature = "live-store"))]
#[test]
fn on_postgres() {
    let status = std::process::Command::new("node")
        .arg("tests/pools.mjs")
        .status()
        .unwrap();
    assert!(status.success());
}

#[cfg(feature = "live-store")]
#[path = "sim/pools.rs"]
mod store;
