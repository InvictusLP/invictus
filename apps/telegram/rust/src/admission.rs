//! Authenticate before decoding either update type.

use std::error::Error as _;

use axum::{
    body::{Body, to_bytes},
    http::{HeaderMap, Request, StatusCode, header},
};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::update::{MAX_BODY_BYTES, TextMessage, parse_update};

const SECRET_HEADER: &str = "x-telegram-bot-api-secret-token";

#[derive(Debug, Eq, PartialEq)]
pub struct InvalidAdmissionSecret;

#[derive(Clone)]
pub struct Admission {
    digest: [u8; 32],
}

pub struct AdmittedUpdate {
    message: Option<TextMessage>,
    pub callback: Option<Callback>,
    pub group: Option<String>,
}

// Group commands can get a single private-chat hint, never an account lookup.
fn group(value: &serde_json::Value) -> Option<String> {
    use crate::update::safe_integer;
    let message = &value["message"];
    let chat = &message["chat"];
    if !matches!(chat["type"].as_str()?, "group" | "supergroup")
        || message["from"]["is_bot"] != false
        || !message["text"].as_str()?.starts_with('/')
        || safe_integer(&value["update_id"])? < 0
    {
        return None;
    }
    Some(safe_integer(&chat["id"]).filter(|id| *id < 0)?.to_string())
}

pub struct Callback {
    pub id: String,
    pub target: Option<(String, i64, Action)>,
}

pub enum Action {
    Home,
    Help,
}

fn callback(value: &serde_json::Value) -> Option<Callback> {
    use crate::update::safe_integer;
    let query = value.get("callback_query")?;
    let id = query["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256)?
        .to_owned();
    let target = (|| {
        let from = &query["from"];
        let message = &query["message"];
        let user = safe_integer(&from["id"])?;
        if safe_integer(&value["update_id"])? < 0
            || user <= 0
            || from["is_bot"] != false
            || message["chat"]["type"] != "private"
            || safe_integer(&message["chat"]["id"])? != user
            || safe_integer(&message["date"])? <= 0
        {
            return None;
        }
        let action = match query["data"].as_str()? {
            "v1:home" => Action::Home,
            "v1:help" => Action::Help,
            _ => return None,
        };
        Some((
            user.to_string(),
            safe_integer(&message["message_id"]).filter(|id| *id > 0)?,
            action,
        ))
    })();
    Some(Callback { id, target })
}

impl AdmittedUpdate {
    pub fn message(&self) -> Option<&TextMessage> {
        self.message.as_ref()
    }
    /// A successful lookup gives trusted transport provenance, not a redeemed code or processed update.
    pub fn into_text_message(self) -> Option<TextMessage> {
        self.message
    }
}

fn digest(value: &[u8]) -> [u8; 32] {
    Sha256::digest(value).into()
}

fn accepts_json(headers: &HeaderMap) -> bool {
    let types = headers.get_all(header::CONTENT_TYPE);
    let mut values = types.iter();
    let Some(content_type) = values
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<mime::Mime>().ok())
    else {
        return false;
    };
    values.next().is_none()
        && content_type.type_() == mime::APPLICATION
        && content_type.subtype() == mime::JSON
        && content_type.suffix().is_none()
        && content_type
            .get_param(mime::CHARSET)
            .is_none_or(|charset| charset == mime::UTF_8)
        && !headers.contains_key(header::CONTENT_ENCODING)
}

impl Admission {
    /// Apply the incumbent configured token length/alphabet without retaining the raw secret.
    pub fn new(secret: &[u8]) -> Result<Self, InvalidAdmissionSecret> {
        if !(32..=256).contains(&secret.len())
            || !secret
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(InvalidAdmissionSecret);
        }
        Ok(Self {
            digest: digest(secret),
        })
    }

    /// Authenticate the single header before inspecting body metadata or reading body frames.
    pub async fn admit(&self, request: Request<Body>) -> Result<AdmittedUpdate, StatusCode> {
        let (parts, body) = request.into_parts();
        {
            let secrets = parts.headers.get_all(SECRET_HEADER);
            let mut fields = secrets.iter();
            let Some(field) = fields.next() else {
                return Err(StatusCode::UNAUTHORIZED);
            };
            if fields.next().is_some() || !bool::from(digest(field.as_bytes()).ct_eq(&self.digest))
            {
                return Err(StatusCode::UNAUTHORIZED);
            }
        }
        if !accepts_json(&parts.headers) {
            return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
        let bytes = to_bytes(body, MAX_BODY_BYTES).await.map_err(|error| {
            if error
                .source()
                .is_some_and(|source| source.is::<http_body_util::LengthLimitError>())
            {
                StatusCode::PAYLOAD_TOO_LARGE
            } else {
                StatusCode::BAD_REQUEST
            }
        })?;
        let value = serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)?;
        Ok(AdmittedUpdate {
            message: parse_update(&value),
            callback: callback(&value),
            group: group(&value),
        })
    }
}
