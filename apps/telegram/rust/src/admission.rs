//! Unmounted webhook admission only. No successful HTTP acknowledgement is provided here.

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

pub struct AdmittedUpdate(Option<TextMessage>);

impl AdmittedUpdate {
    /// A successful lookup gives trusted transport provenance, not a redeemed code or processed update.
    pub fn into_text_message(self) -> Option<TextMessage> {
        self.0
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
        Ok(AdmittedUpdate(parse_update(&value)))
    }
}
