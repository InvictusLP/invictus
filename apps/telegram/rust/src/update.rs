//! Pure Telegram update decoding. Authentication and delivery belong to the server.

use serde_json::Value;

pub(crate) const MAX_BODY_BYTES: usize = 64 * 1024;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
const MAX_TEXT_SCALARS: usize = 4096;

/// A private text update eligible for the existing command protocol.
/// This does not prove the request is authenticated.
pub struct TextMessage {
    update_id: i64,
    sender: i64,
    chat: i64,
    text: String,
}

impl TextMessage {
    pub fn update_id(&self) -> i64 {
        self.update_id
    }

    pub fn telegram_user(&self) -> String {
        self.sender.to_string()
    }

    pub fn chat_id(&self) -> String {
        self.chat.to_string()
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn idempotency_key(&self) -> String {
        format!("telegram-update-{}", self.update_id)
    }
}

pub(crate) fn safe_integer(value: &Value) -> Option<i64> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER).then_some(number as i64)
}

/// Return no message for an unrecognized, out-of-budget or malformed JSON body.
pub fn text_message_of(body: &[u8]) -> Option<TextMessage> {
    if body.len() > MAX_BODY_BYTES {
        return None;
    }
    parse_update(&serde_json::from_slice(body).ok()?)
}

pub(crate) fn parse_update(update: &Value) -> Option<TextMessage> {
    let update_id = safe_integer(update.get("update_id")?).filter(|id| *id >= 0)?;
    let message = update.get("message")?;
    let sender = message.get("from")?;
    let sender_id = safe_integer(sender.get("id")?).filter(|id| *id > 0)?;
    match sender.get("is_bot") {
        None | Some(Value::Bool(false)) => {}
        _ => return None,
    }
    let chat = message.get("chat")?;
    if chat.get("type")?.as_str()? != "private" {
        return None;
    }
    let chat_id = safe_integer(chat.get("id")?)?;
    let text = message.get("text")?.as_str()?;
    if text.chars().take(MAX_TEXT_SCALARS + 1).count() > MAX_TEXT_SCALARS {
        return None;
    }
    Some(TextMessage {
        update_id,
        sender: sender_id,
        chat: chat_id,
        text: text.into(),
    })
}
