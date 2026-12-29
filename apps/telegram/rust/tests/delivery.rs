#![cfg(feature = "webhook-admission")]

use axum::http::StatusCode;
use invictus_telegram::delivery::{DeliveryKind, delivery_page};
use serde_json::{Value, json};

fn item() -> Value {
    json!({"id":"delivery_123", "telegramUser":"7", "kind":"alert",
        "text":"Price moved", "href":"/alerts?view=recent", "createdAt":1793145600})
}

fn checked(value: Value) -> bool {
    delivery_page(StatusCode::OK, value.to_string().as_bytes()).is_ok()
}

#[test]
fn reads_empty_complete_and_populated_pages_without_sending_anything() {
    let empty = delivery_page(StatusCode::OK, br#"{"items":[],"nextCursor":null}"#).unwrap();
    assert!(empty.items().is_empty());
    assert!(empty.next_cursor().is_none());
    let encoded = json!({"items":[item()],"nextCursor":"opaque"}).to_string();
    let valid = delivery_page(StatusCode::OK, encoded.as_bytes()).unwrap();
    let [row] = valid.items() else {
        panic!("expected one known row");
    };
    assert_eq!(row.id(), "delivery_123");
    assert_eq!(row.telegram_user(), "7");
    assert!(row.kind() == DeliveryKind::Alert);
    assert_eq!(row.text(), "Price moved");
    assert_eq!(row.href(), Some("/alerts?view=recent"));
    assert_eq!(row.created_at(), 1793145600);
    assert_eq!(valid.next_cursor(), Some("opaque"));
}

#[test]
fn malformed_or_failed_pages_never_yield_an_empty_or_partial_queue() {
    for status in [
        StatusCode::NO_CONTENT,
        StatusCode::NOT_FOUND,
        StatusCode::SERVICE_UNAVAILABLE,
    ] {
        assert!(delivery_page(status, br#"{"items":[],"nextCursor":null}"#).is_err());
    }
    for body in [
        r#"{}"#,
        r#"{"items":[]}"#,
        r#"{"items":[],"nextCursor":""}"#,
        r#"[[],null]"#,
        r#"{"items":[],"items":[],"nextCursor":null}"#,
        r#"{"items":[{"id":"delivery_123","telegramUser":"7","telegramUser":"8","kind":"alert","text":"x","href":null,"createdAt":1}],"nextCursor":null}"#,
        r#"{"items":[{"id":"delivery_123","telegramUser":"7","kind":"alert","text":"x","createdAt":1}],"nextCursor":null}"#,
        r#"{"items":[["delivery_123","7","alert","x",null,1]],"nextCursor":null}"#,
    ] {
        assert!(
            delivery_page(StatusCode::OK, body.as_bytes()).is_err(),
            "{body}"
        );
    }
    assert!(!checked(json!({"items":[item(),item()],"nextCursor":null})));
    for (k, bad) in [
        ("id", json!("short")),
        ("telegramUser", json!("-7")),
        ("kind", json!("unrecognized")),
        ("text", json!("")),
        ("text", json!("🌐".repeat(4097))),
        ("href", json!("//outside.test")),
        ("href", json!("/\\outside.test")),
        ("createdAt", json!(-1)),
        ("createdAt", json!(9007199254740992_i64)),
    ] {
        let mut corrupt = item();
        corrupt[k] = bad;
        assert!(
            !checked(json!({"items":[item(),corrupt],"nextCursor":null})),
            "{k}"
        );
    }
}

#[test]
fn enforces_page_and_body_caps() {
    let rows: Vec<_> = (0..51)
        .map(|i| {
            let mut row = item();
            row["id"] = json!(format!("delivery_{i}"));
            row
        })
        .collect();
    assert!(checked(json!({"items":&rows[..50],"nextCursor":null})));
    assert!(!checked(json!({"items":rows,"nextCursor":null})));
    let mut bytes = br#"{"items":[],"nextCursor":null}"#.to_vec();
    bytes.resize(1_500_000, b' ');
    assert!(delivery_page(StatusCode::OK, &bytes).is_ok());
    bytes.push(b' ');
    assert!(delivery_page(StatusCode::OK, &bytes).is_err());
}
