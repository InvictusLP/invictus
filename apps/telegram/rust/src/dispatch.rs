//! Plans internal Telegram calls from typed, admitted updates. Performs no I/O.

use serde_json::{Value, json};

use crate::{
    admission::AdmittedUpdate,
    command::{Command, command_of},
};

pub enum Dispatch {
    Ignore,
    Page(crate::command::Page),
    Start(StatusRequest),
    Help,
    LinkInstruction,
    Unavailable,
    Status(StatusRequest),
    Redeem(LinkRequest),
}

pub struct StatusRequest(pub String);

impl StatusRequest {
    /// The asking Telegram user, not an Invictus account or a client-provided query identifier.
    pub fn path_and_query(&self) -> String {
        format!("/v1/telegram/status?telegramUser={}", self.0)
    }
}

pub struct LinkRequest {
    code: String,
    telegram_user: String,
    chat_id: String,
    idempotency_key: String,
}

impl LinkRequest {
    pub const PATH: &'static str = "/v1/telegram/link";

    pub fn body(&self) -> Value {
        json!({"code": self.code, "telegramUser": self.telegram_user, "chatId": self.chat_id})
    }

    pub fn idempotency_key(&self) -> &str {
        &self.idempotency_key
    }
}

fn crockford_code(value: &str) -> bool {
    value.len() == 8
        && value.bytes().all(|byte| {
            matches!(byte, b'0'..=b'9' |
        b'A'..=b'H' | b'J' | b'K' | b'M' | b'N' | b'P'..=b'T' | b'V'..=b'Z')
        })
}

/// Plan only. An admitted update does not authorize account reads or code redemption on its own.
pub fn plan(update: AdmittedUpdate) -> Dispatch {
    let Some(message) = update.into_text_message() else {
        return Dispatch::Ignore;
    };
    match command_of(message.text()) {
        Some(Command::Page(page)) => Dispatch::Page(page),
        Some(Command::Start) => Dispatch::Start(StatusRequest(message.telegram_user())),
        Some(Command::Help) => Dispatch::Help,
        Some(Command::Status) => Dispatch::Status(StatusRequest(message.telegram_user())),
        Some(Command::Link(code)) if crockford_code(code.as_str()) => {
            Dispatch::Redeem(LinkRequest {
                code: code.as_str().into(),
                telegram_user: message.telegram_user(),
                chat_id: message.chat_id(),
                idempotency_key: message.idempotency_key(),
            })
        }
        Some(Command::Link(_)) => Dispatch::Unavailable,
        None => Dispatch::LinkInstruction,
    }
}
