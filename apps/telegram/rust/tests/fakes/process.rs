//! Test-only executable path. Production never accepts a configurable Telegram origin.
use super::*;
use std::process::Command;

#[tokio::test]
async fn child() {
    let Ok(port) = std::env::var("TEST_BOT_PORT") else {
        return;
    };
    let port = port.parse::<u16>().unwrap();
    let origin = Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
    let args = std::env::var("TEST_SETUP")
        .unwrap_or_default()
        .split_whitespace()
        .map(String::from)
        .collect();
    let stop = async {
        tokio::task::spawn_blocking(|| std::io::stdin().read_line(&mut String::new()))
            .await
            .unwrap()
            .unwrap();
    };
    start(origin, args, stop).await.unwrap();
}

#[test]
fn bot_api() {
    let status = Command::new("node")
        .arg("tests/fakes/bot.mjs")
        .arg(std::env::current_exe().unwrap())
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn linked_account() {
    let status = Command::new("node")
        .arg("tests/fakes/account.mjs")
        .arg(std::env::current_exe().unwrap())
        .status()
        .unwrap();
    assert!(status.success());
}
