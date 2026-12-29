#![cfg(feature = "webhook-admission")]

#[test]
fn webhook_vectors() {
    let status = std::process::Command::new("node")
        .arg("tests/fakes/webhook.mjs")
        .arg(env!("CARGO_BIN_EXE_invictus-telegram"))
        .status()
        .unwrap();
    assert!(status.success());
}
