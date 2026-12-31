use invictus_telegram::update::text_message_of;
use serde_json::{Value, json};

fn valid() -> Value {
    json!({
        "update_id": 9,
        "message": {
            "from": { "id": 7 },
            "chat": { "id": 7, "type": "private" },
            "text": "/start 23456789"
        }
    })
}

#[test]
fn private_text_and_retries_match_existing_wire() {
    let value = valid();
    let encoded = value.to_string();
    let message = text_message_of(encoded.as_bytes()).unwrap();
    assert_eq!(
        (
            message.update_id(),
            message.telegram_user(),
            message.chat_id()
        ),
        (9, "7".into(), "7".into())
    );
    assert_eq!(message.text(), "/start 23456789");
    assert_eq!(message.idempotency_key(), "telegram-update-9");
    let changed = encoded.replace("\":9", "\":10");
    assert_ne!(
        text_message_of(changed.as_bytes())
            .unwrap()
            .idempotency_key(),
        message.idempotency_key()
    );
}

#[test]
fn only_supported_shapes_are_parsed() {
    for (key, value) in [
        ("/message/chat/type", json!("group")),
        ("/message/chat/id", json!(9_007_199_254_740_992_i64)),
        ("/message/from/is_bot", json!(true)),
        ("/message/from/is_bot", Value::Null),
        ("/message/from/id", json!(-1)),
        ("/message/from/id", json!("7")),
        ("/message/text", Value::Null),
        ("/update_id", json!(1.5)),
        ("/update_id", json!(-1)),
    ] {
        let mut update = valid();
        let (path, field) = key.rsplit_once('/').unwrap();
        update.pointer_mut(path).unwrap()[field] = value;
        assert!(
            text_message_of(update.to_string().as_bytes()).is_none(),
            "{key}"
        );
    }
    assert!(text_message_of(br#"{"update_id":9,"edited_message":{}}"#).is_none());
    assert!(text_message_of(br#"{"update_id":9,"message":null}"#).is_none());
    assert!(text_message_of(b"null").is_none());
    assert!(text_message_of(b"{not json").is_none());
}

#[test]
fn enforces_existing_unicode_and_body_limits() {
    let mut update = valid();
    update["message"]["text"] = json!("🌐".repeat(4096));
    assert!(text_message_of(update.to_string().as_bytes()).is_some());
    update["message"]["text"] = json!("🌐".repeat(4097));
    assert!(text_message_of(update.to_string().as_bytes()).is_none());
    let mut body = valid().to_string().into_bytes();
    body.resize(64 * 1024, b' ');
    assert!(text_message_of(&body).is_some());
    body.push(b' ');
    assert!(text_message_of(&body).is_none());
}

#[test]
fn accepts_integral_json_spellings_and_signed_chat_ids_like_zod() {
    let message = text_message_of(
        br#"{"update_id":-0.0,"message":{"from":{"id":7e0,"is_bot":false},"chat":{"id":-7.0,"type":"private"},"text":""}}"#,
    )
    .unwrap();
    assert_eq!(message.idempotency_key(), "telegram-update-0");
    assert_eq!(message.chat_id(), "-7");
    assert_eq!(message.text(), "");
}

#[test]
fn preserves_wire_ids_at_float_boundaries() {
    let message = text_message_of(
        br#"{"update_id":9007199254740991.0,"message":{"from":{"id":7},"chat":{"id":7,"type":"private"},"text":"x"}}"#,
    )
    .unwrap();
    assert_eq!(
        message.idempotency_key(),
        "telegram-update-9007199254740991"
    );
}
