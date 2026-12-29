//! Privy as the vendor: whose an access token is, by the keys it publishes, and the logins its own user has linked.
use std::{
    fmt::Write as _,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_providers::http::{Client, Request};
use serde_json::Value;

use super::{
    input::length,
    vendor::{Logins, Provider, TokenRefusal, Tokens, Told, Vendor, VendorAway, VendorLogin},
};
use crate::access_token::{ConfirmedKeyset, PrivyVerifier, Refusal};

const USERS: &str = "https://api.privy.io/v1/users/";
const TIMEOUT: Duration = Duration::from_secs(5);
/// The least time between two reads of the keys, so a flood of made-up key ids costs one a minute.
const REREAD: Duration = Duration::from_secs(60);
const MAX_KEYS_BYTES: usize = 65_536;
const MAX_USER_BYTES: usize = 262_144;
const MAX_LOGINS: usize = 200;

/// The body of a 200, else that there is none. What went wrong is not told apart, so no address or secret is.
type Fetch = Box<dyn Fn(Request) -> Told<'static, Vec<u8>> + Send + Sync>;

#[derive(Default)]
struct Keys {
    verifier: Option<Arc<PrivyVerifier>>,
    /// The last read, failed or not. It never makes the keys fresher.
    tried_at: Option<Instant>,
}

pub struct Privy {
    app_id: String,
    keys_url: String,
    secret: Option<String>,
    fetch: Fetch,
    keys: Mutex<Keys>,
    /// Held by the one read of the keys that runs; what already verifies does not wait for it.
    reading: tokio::sync::Mutex<()>,
}

impl Privy {
    /// Without the app's secret tokens are checked and the linked logins cannot be read.
    pub fn new(app_id: String, keys_url: String, secret: Option<String>) -> Self {
        let client = Arc::new(Client::new(32));
        let fetch = move |request| -> Told<'static, Vec<u8>> {
            let client = Arc::clone(&client);
            Box::pin(async move {
                let answer = client
                    .guarded_fetch(request)
                    .await
                    .map_err(|_| VendorAway)?;
                (answer.status == 200)
                    .then(|| answer.body.clone())
                    .ok_or(VendorAway)
            })
        };
        Self::over(app_id, keys_url, secret, Box::new(fetch))
    }

    fn over(app_id: String, keys_url: String, secret: Option<String>, fetch: Fetch) -> Self {
        Self {
            app_id,
            keys_url,
            secret,
            fetch,
            keys: Mutex::default(),
            reading: tokio::sync::Mutex::default(),
        }
    }

    pub fn vendor(self) -> Vendor {
        let privy = Arc::new(self);
        Vendor {
            // Privy's user names its wallets, and nothing in it proves which were made there and never exported.
            wallets: None,
            logins: privy
                .secret
                .is_some()
                .then(|| Arc::clone(&privy) as Arc<dyn Logins>),
            tokens: Some(privy),
        }
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Keys> {
        self.keys.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn check(&self, token: &str) -> Result<String, Refusal> {
        let verifier = self.held().verifier.clone();
        let verified = verifier.ok_or(Refusal::KeysUnavailable)?.verify(token)?;
        Ok(verified.subject().to_owned())
    }

    /// Reads the keys again, unless that was tried less than a minute ago.
    async fn reread(&self) {
        let _one = self.reading.lock().await;
        {
            let mut keys = self.held();
            if keys.tried_at.is_some_and(|at| at.elapsed() < REREAD) {
                return;
            }
            keys.tried_at = Some(Instant::now());
        }
        let obtained_at = Instant::now();
        let request = Request {
            max_bytes: MAX_KEYS_BYTES,
            timeout: TIMEOUT,
            ..Request::get(&self.keys_url, &["application/json"])
        };
        let Ok(bytes) = (self.fetch)(request).await else {
            return;
        };
        let source = ConfirmedKeyset {
            bytes: &bytes,
            obtained_at,
        };
        // A set that cannot be read leaves the one before it, which ends at its own age.
        if let Ok(verifier) = PrivyVerifier::from_confirmed(&self.app_id, source) {
            self.held().verifier = Some(Arc::new(verifier));
        }
    }

    async fn verify(&self, token: &str) -> Result<String, TokenRefusal> {
        let mut checked = self.check(token);
        if matches!(checked, Err(Refusal::UnknownKey | Refusal::KeysUnavailable)) {
            self.reread().await;
            checked = self.check(token);
        }
        checked.map_err(|refusal| match refusal {
            Refusal::KeysUnavailable => TokenRefusal::KeysAway,
            Refusal::Invalid | Refusal::Expired | Refusal::UnknownKey => TokenRefusal::Invalid,
        })
    }

    async fn linked(&self, user: &str) -> Result<Vec<VendorLogin>, VendorAway> {
        let secret = self.secret.as_deref().ok_or(VendorAway)?;
        let basic = STANDARD.encode(format!("{}:{secret}", self.app_id));
        let request = Request {
            max_bytes: MAX_USER_BYTES,
            timeout: TIMEOUT,
            headers: vec![
                ("authorization".to_owned(), format!("Basic {basic}")),
                ("privy-app-id".to_owned(), self.app_id.clone()),
            ],
            ..Request::get(format!("{USERS}{}", component(user)), &["application/json"])
        };
        logins(&(self.fetch)(request).await?)
    }
}

/// Text as one part of a path.
fn component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// The logins of Privy's user that an account keeps. A wallet of Privy's own is the account's wallet and no login.
fn logins(body: &[u8]) -> Result<Vec<VendorLogin>, VendorAway> {
    let user: Value = serde_json::from_slice(body).map_err(|_| VendorAway)?;
    let linked = user["linked_accounts"]
        .as_array()
        .filter(|linked| linked.len() <= MAX_LOGINS)
        .ok_or(VendorAway)?;
    Ok(linked.iter().filter_map(login).collect())
}

/// `None` for a method that is not kept, and for an entry that is not of the form Privy documents.
fn login(entry: &Value) -> Option<VendorLogin> {
    let text = |name: &str, min: usize, max: usize| match entry.get(name) {
        None => Some(None),
        Some(Value::String(text)) if (min..=max).contains(&length(text)) => Some(Some(text)),
        Some(_) => None,
    };
    let kind = text("type", 0, 64)??;
    let subject = text("subject", 1, 256)?;
    let address = text("address", 1, 128)?;
    let client = text("wallet_client", 0, 64)?;
    let (provider, subject) = match kind.as_str() {
        "google_oauth" => (Provider::Google, subject?),
        "wallet" if client.is_none_or(|client| client != "privy") => (Provider::Wallet, address?),
        _ => return None,
    };
    Some(VendorLogin {
        provider,
        subject: subject.clone(),
    })
}

impl Tokens for Privy {
    fn user<'a>(&'a self, token: &'a str) -> Told<'a, String, TokenRefusal> {
        Box::pin(self.verify(token))
    }
}

impl Logins for Privy {
    fn of<'a>(&'a self, user: &'a str) -> Told<'a, Vec<VendorLogin>> {
        Box::pin(self.linked(user))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
    use serde_json::json;

    use super::*;
    use crate::public_v1::{address, unix_seconds};

    /// The generator of P-256, so the public key of the number one: a key that is nobody's secret.
    const X: &str = "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
    const Y: &str = "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";

    fn keys(kid: &str) -> Vec<u8> {
        let part = |hex| URL_SAFE_NO_PAD.encode(address::bytes(hex).unwrap());
        let key = json!({"kty": "EC", "crv": "P-256", "kid": kid, "x": part(X), "y": part(Y), "alg": "ES256"});
        json!({"keys": [key]}).to_string().into_bytes()
    }

    fn token(kid: &str, claims: Value) -> String {
        let head = "3041020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420";
        let der = address::bytes(&format!("{head}{:064x}", 1)).unwrap();
        let header = Header {
            kid: Some(kid.to_owned()),
            ..Header::new(Algorithm::ES256)
        };
        encode(&header, &claims, &EncodingKey::from_ec_der(&der)).unwrap()
    }

    fn claims(changes: Value) -> Value {
        let exp = unix_seconds().unwrap() + 600;
        let mut claims =
            json!({"iss": "privy.io", "aud": "app", "sub": "did:privy:one", "exp": exp});
        for (name, value) in changes.as_object().unwrap() {
            claims[name] = value.clone();
        }
        claims
    }

    /// Answers each read in turn, and nothing after the last.
    fn privy(answers: Vec<Option<Vec<u8>>>) -> (Privy, Arc<AtomicUsize>) {
        let reads = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&reads);
        let fetch = move |_: Request| -> Told<'static, Vec<u8>> {
            let at = count.fetch_add(1, Ordering::SeqCst);
            let answer = answers.get(at).cloned().flatten().ok_or(VendorAway);
            Box::pin(async {
                tokio::task::yield_now().await;
                answer
            })
        };
        let url = "https://keys.test/".to_owned();
        let secret = Some("secret".to_owned());
        let privy = Privy::over("app".to_owned(), url, secret, Box::new(fetch));
        (privy, reads)
    }

    fn a_minute_later(privy: &Privy) {
        privy.held().tried_at = Instant::now().checked_sub(REREAD);
    }

    #[tokio::test]
    async fn a_token_is_its_users_and_no_other_is_taken() {
        let (privy, reads) = privy(vec![Some(keys("one"))]);
        let good = token("one", claims(json!({})));
        let (a, b) = tokio::join!(privy.verify(&good), privy.verify(&good));
        assert_eq!(a.as_deref(), Ok("did:privy:one"));
        assert_eq!(a, b);
        for changes in [
            json!({"iss": "other"}),
            json!({"aud": "other"}),
            json!({"exp": 1}),
            json!({"nbf": 9_000_000_000_u64}),
            json!({"sub": ""}),
        ] {
            let bad = token("one", claims(changes.clone()));
            assert_eq!(
                privy.verify(&bad).await,
                Err(TokenRefusal::Invalid),
                "{changes}"
            );
        }
        let mut forged: Vec<&str> = good.split('.').collect();
        let other = token("one", claims(json!({"sub": "did:privy:two"})));
        forged[1] = other.split('.').nth(1).unwrap();
        for bad in [forged.join("."), String::new(), "a.b.c".to_owned()] {
            assert_eq!(privy.verify(&bad).await, Err(TokenRefusal::Invalid));
        }
        assert_eq!(reads.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_new_key_is_found_once_a_minute_at_most() {
        let (privy, reads) = privy(vec![Some(keys("one")), None, Some(keys("two"))]);
        let (old, new) = (
            token("one", claims(json!({}))),
            token("two", claims(json!({}))),
        );
        assert!(privy.verify(&old).await.is_ok());
        for _ in 0..3 {
            assert_eq!(privy.verify(&new).await, Err(TokenRefusal::Invalid));
        }
        assert_eq!(reads.load(Ordering::SeqCst), 1);
        a_minute_later(&privy);
        // A read that fails leaves the keys that were there.
        assert_eq!(privy.verify(&new).await, Err(TokenRefusal::Invalid));
        assert!(privy.verify(&old).await.is_ok());
        a_minute_later(&privy);
        assert!(privy.verify(&new).await.is_ok());
        assert_eq!(privy.verify(&old).await, Err(TokenRefusal::Invalid));
        assert_eq!(reads.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn without_keys_no_token_is_judged() {
        for answer in [None, Some(b"{".to_vec()), Some(b"{\"keys\": []}".to_vec())] {
            let (privy, reads) = privy(vec![answer]);
            let good = token("one", claims(json!({})));
            assert_eq!(privy.verify(&good).await, Err(TokenRefusal::KeysAway));
            assert_eq!(privy.verify(&good).await, Err(TokenRefusal::KeysAway));
            assert_eq!(reads.load(Ordering::SeqCst), 1);
        }
    }

    #[tokio::test]
    async fn only_logins_that_are_kept_are_read() {
        let body = json!({"linked_accounts": [
            {"type": "google_oauth", "subject": "g-1", "email": "x"},
            {"type": "google_oauth"},
            {"type": "wallet", "address": "0xabc", "wallet_client": "metamask"},
            {"type": "wallet", "address": "0xdef"},
            {"type": "wallet", "address": "0x123", "wallet_client": "privy"},
            {"type": "wallet", "address": "0x456", "wallet_client": null},
            {"type": "telegram", "subject": "t"},
            {"type": "google_oauth", "subject": "x".repeat(257)},
            5
        ]});
        let (one, _) = privy(vec![Some(body.to_string().into_bytes())]);
        let listed = one.linked("did:privy:one").await.unwrap();
        let listed: Vec<_> = listed.iter().map(|login| login.subject.as_str()).collect();
        assert_eq!(listed, ["g-1", "0xabc", "0xdef"]);
        let many = json!({"linked_accounts": vec![5; 201]});
        for bad in [json!({}), json!([]), many] {
            assert_eq!(logins(bad.to_string().as_bytes()), Err(VendorAway));
        }
        assert_eq!(
            component("did:privy:a/../b?"),
            "did%3Aprivy%3Aa%2F%2E%2E%2Fb%3F"
        );
    }
}
