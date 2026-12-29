#![cfg(feature = "webhook-admission")]

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use invictus_telegram::{
    admission::{Admission, AdmittedUpdate},
    dispatch::{Dispatch, LinkRequest, plan},
};
use serde_json::json;

const FIXTURE: &str = "Local_fixture_only_for_test_01234567";

async fn admitted(text: &str) -> AdmittedUpdate {
    let msg = json!({
        "update_id": 9,
        "message": {"from":{"id":7},"chat":{"id":-42,"type":"private"},"text":text},
        "telegramUser":"999",
        "chatId":"999"
    });
    let req = Request::post("/telegram/webhook")
        .header("content-type", "application/json")
        .header("x-telegram-bot-api-secret-token", FIXTURE)
        .body(Body::from(msg.to_string()))
        .unwrap();
    Admission::new(FIXTURE.as_bytes())
        .unwrap()
        .admit(req)
        .await
        .ok()
        .unwrap()
}

#[tokio::test]
async fn status_targets_the_asking_sender_only() {
    let Dispatch::Status(request) = plan(admitted("/status@the_bot").await) else {
        panic!("status not planned");
    };
    assert_eq!(
        request.path_and_query(),
        "/v1/telegram/status?telegramUser=7"
    );
    assert!(matches!(
        plan(admitted("/status 999").await),
        Dispatch::LinkInstruction
    ));
    assert!(matches!(plan(admitted("/help").await), Dispatch::Help));
}

#[tokio::test]
async fn redeem_preserves_wire_and_same_retry_identity() {
    let Dispatch::Redeem(first) = plan(admitted("/start 23ab5678").await) else {
        panic!("link not planned");
    };
    let Dispatch::Redeem(second) = plan(admitted("/START@the_bot 23AB5678").await) else {
        panic!("same link not planned");
    };
    assert_eq!(LinkRequest::PATH, "/v1/telegram/link");
    assert_eq!(
        first.body(),
        json!({"code":"23AB5678","telegramUser":"7","chatId":"-42"})
    );
    assert_eq!(first.body(), second.body());
    assert_eq!(first.idempotency_key(), "telegram-update-9");
    assert_eq!(first.idempotency_key(), second.idempotency_key());
    for ch in ['I', 'L', 'O', 'U'] {
        assert!(matches!(
            plan(admitted(&format!("/start {ch}2345678")).await),
            Dispatch::Unavailable
        ));
    }
}

#[tokio::test]
async fn missing_secret_cannot_create_a_dispatch_plan() {
    let input = Request::post("/telegram/webhook")
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .unwrap();
    assert!(matches!(
        Admission::new(FIXTURE.as_bytes())
            .unwrap()
            .admit(input)
            .await,
        Err(StatusCode::UNAUTHORIZED)
    ));
}
