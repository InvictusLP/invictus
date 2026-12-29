//! The challenge of the sign-in form, checked with Cloudflare Turnstile.
use std::{net::IpAddr, time::Duration};

use invictus_providers::http::Request;
use serde_json::Value;
use url::form_urlencoded::Serializer;

use super::vendor::{Fetch, Told, VendorAway, guarded};

const VERIFY: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BYTES: usize = 16_384;

/// Whether the visitor passed the form's challenge.
pub trait Challenges: Send + Sync {
    fn passed<'a>(&'a self, token: &'a str, visitor: IpAddr) -> Told<'a, bool>;
}

pub struct Turnstile {
    secret: String,
    fetch: Fetch,
}

impl Turnstile {
    pub fn new(secret: String) -> Self {
        Self {
            secret,
            fetch: guarded(),
        }
    }

    async fn ask(&self, token: &str, visitor: IpAddr) -> Result<bool, VendorAway> {
        let form = Serializer::new(String::new())
            .append_pair("secret", &self.secret)
            .append_pair("response", token)
            .append_pair("remoteip", &visitor.to_string())
            .finish();
        let kind = "application/x-www-form-urlencoded";
        let request = Request {
            max_bytes: MAX_BYTES,
            timeout: TIMEOUT,
            // The secret goes to this address and to no other it might name.
            max_redirects: 0,
            headers: vec![("content-type".to_owned(), kind.to_owned())],
            body: Some(form),
            ..Request::get(VERIFY, &["application/json"])
        };
        let answer = (self.fetch)(request).await?;
        let answer: Value = serde_json::from_slice(&answer).map_err(|_| VendorAway)?;
        answer["success"].as_bool().ok_or(VendorAway)
    }
}

impl Challenges for Turnstile {
    fn passed<'a>(&'a self, token: &'a str, visitor: IpAddr) -> Told<'a, bool> {
        Box::pin(self.ask(token, visitor))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_clear_yes_passes() {
        for (body, passes) in [
            (Some(r#"{"success": true, "hostname": "x"}"#), Ok(true)),
            (
                Some(r#"{"success": false, "error-codes": ["x"]}"#),
                Ok(false),
            ),
            (Some(r#"{"success": "true"}"#), Err(VendorAway)),
            (Some("[]"), Err(VendorAway)),
            (Some("<html>"), Err(VendorAway)),
            (None, Err(VendorAway)),
        ] {
            let turnstile = Turnstile {
                secret: "s&t".to_owned(),
                fetch: Box::new(move |request| {
                    assert_eq!(
                        request.body.as_deref(),
                        Some("secret=s%26t&response=a+b%3D&remoteip=203.0.113.7")
                    );
                    Box::pin(async move { body.map(|body| body.into()).ok_or(VendorAway) })
                }),
            };
            let visitor = IpAddr::from([203, 0, 113, 7]);
            assert_eq!(turnstile.ask("a b=", visitor).await, passes, "{body:?}");
        }
    }
}
