//! Independently verifies ES256 against an acquired keyset, never keys from a JWT.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, crypto::CryptoProvider, decode, errors::ErrorKind,
};
use serde::{Deserialize, Deserializer};
use std::{
    collections::HashMap,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const ISSUER: &str = "privy.io";
const MAX_TOKEN: usize = 4096;
const MAX_HEADER: usize = 512;
const MAX_JWKS: usize = 65_536;
const MAX_KEYS: usize = 20;
const MAX_KEY_AGE: Duration = Duration::from_secs(600);
const LEEWAY: u64 = 5;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    Invalid,
    Expired,
    /// It names a key that is not in the set, which may be newer than the set.
    UnknownKey,
    KeysUnavailable,
}

// The parent keeps the confirmed keyset sealed until acquisition is independently available.
pub(crate) struct ConfirmedKeyset<'a> {
    pub(crate) bytes: &'a [u8],
    pub(crate) obtained_at: Instant,
}

pub(crate) struct PrivyVerifier {
    keys: HashMap<String, DecodingKey>,
    obtained_at: Instant,
    audience: String,
    validation: Validation,
}

pub(crate) struct VerifiedSubject {
    subject: String,
    #[cfg(feature = "sign-in-staging")]
    expires_at: u64,
}

impl VerifiedSubject {
    pub(crate) fn subject(&self) -> &str {
        &self.subject
    }
    #[cfg(feature = "sign-in-staging")]
    pub(crate) fn expires_at(&self) -> u64 {
        self.expires_at
    }
}

#[derive(Deserialize)]
struct Keyset {
    keys: Vec<JwkInput>,
}

#[derive(Deserialize)]
struct JwkInput {
    kty: Option<String>,
    crv: Option<String>,
    kid: Option<String>,
    x: Option<String>,
    y: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProtectedHeader {
    alg: String,
    kid: String,
    #[serde(rename = "typ")]
    _typ: Option<String>,
    #[serde(rename = "cty")]
    _cty: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: Audience,
    sub: String,
    exp: u64,
    #[serde(default, deserialize_with = "some_numeric_date")]
    nbf: Option<u64>,
}

fn some_numeric_date<'de, D: Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    u64::deserialize(d).map(Some)
}

fn bounded(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.encode_utf16().count() <= limit
}

fn canonical_coordinate(value: &str) -> bool {
    value.len() == 43
        && URL_SAFE_NO_PAD
            .decode(value.as_bytes())
            .is_ok_and(|raw| raw.len() == 32 && URL_SAFE_NO_PAD.encode(raw) == value)
}

fn fresh(obtained: Instant, now: Instant) -> bool {
    now.checked_duration_since(obtained)
        .is_some_and(|age| age < MAX_KEY_AGE)
}

pub(crate) fn wall_now() -> Result<u64, Refusal> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Refusal::KeysUnavailable)?
        .as_secs();
    if now < LEEWAY {
        return Err(Refusal::KeysUnavailable);
    }
    Ok(now)
}

fn validate_time(exp: u64, nbf: Option<u64>, now: u64) -> Result<(), Refusal> {
    if exp == 0
        || exp > MAX_SAFE_INTEGER
        || nbf.is_some_and(|value| value > MAX_SAFE_INTEGER || value > now.saturating_add(LEEWAY))
    {
        return Err(Refusal::Invalid);
    }
    if exp <= now.saturating_sub(LEEWAY) {
        return Err(Refusal::Expired);
    }
    Ok(())
}

impl PrivyVerifier {
    pub(crate) fn from_confirmed(
        audience: &str,
        source: ConfirmedKeyset<'_>,
    ) -> Result<Self, Refusal> {
        if !bounded(audience, 128)
            || source.bytes.len() > MAX_JWKS
            || !fresh(source.obtained_at, Instant::now())
        {
            return Err(Refusal::KeysUnavailable);
        }
        let set =
            serde_json::from_slice::<Keyset>(source.bytes).map_err(|_| Refusal::KeysUnavailable)?;
        if set.keys.len() > MAX_KEYS {
            return Err(Refusal::KeysUnavailable);
        }
        let mut keys = HashMap::new();
        for key in set.keys {
            if key.kty.as_deref() != Some("EC") || key.crv.as_deref() != Some("P-256") {
                continue;
            }
            let (Some(kid), Some(x), Some(y)) = (key.kid, key.x, key.y) else {
                return Err(Refusal::KeysUnavailable);
            };
            if !bounded(&kid, 128)
                || !canonical_coordinate(&x)
                || !canonical_coordinate(&y)
                || keys.contains_key(&kid)
            {
                return Err(Refusal::KeysUnavailable);
            }
            let key =
                DecodingKey::from_ec_components(&x, &y).map_err(|_| Refusal::KeysUnavailable)?;
            keys.insert(kid, key);
        }
        if keys.is_empty() {
            return Err(Refusal::KeysUnavailable);
        }

        let mut validation = Validation::new(Algorithm::ES256);
        validation.leeway = LEEWAY;
        validation.validate_exp = true;
        validation.validate_nbf = true;
        validation.set_required_spec_claims(&["iss", "aud", "exp", "sub"]);
        validation.set_issuer(&[ISSUER]);
        validation.set_audience(&[audience]);
        Ok(Self {
            keys,
            obtained_at: source.obtained_at,
            audience: audience.to_owned(),
            validation,
        })
    }

    pub(crate) fn verify(&self, token: &str) -> Result<VerifiedSubject, Refusal> {
        if token.len() > MAX_TOKEN {
            return Err(Refusal::Invalid);
        }
        let mut parts = token.split('.');
        let head = parts
            .next()
            .filter(|h| !h.is_empty() && h.len() <= MAX_HEADER)
            .ok_or(Refusal::Invalid)?;
        if parts.next().is_none_or(str::is_empty)
            || parts.next().is_none_or(str::is_empty)
            || parts.next().is_some()
        {
            return Err(Refusal::Invalid);
        }
        let head = URL_SAFE_NO_PAD
            .decode(head.as_bytes())
            .map_err(|_| Refusal::Invalid)?;
        let head: ProtectedHeader = serde_json::from_slice(&head).map_err(|_| Refusal::Invalid)?;
        if head.alg != "ES256" || !bounded(&head.kid, 128) {
            return Err(Refusal::Invalid);
        }
        if !fresh(self.obtained_at, Instant::now()) {
            return Err(Refusal::KeysUnavailable);
        }
        let key = self.keys.get(&head.kid).ok_or(Refusal::UnknownKey)?;
        wall_now()?;
        if CryptoProvider::try_get_default().is_none() {
            return Err(Refusal::KeysUnavailable);
        }
        // The header only selects an already trusted key. No claims are read outside JOSE validation.
        let data = decode::<Claims>(token, key, &self.validation).map_err(|e| match e.kind() {
            ErrorKind::ExpiredSignature => Refusal::Expired,
            _ => Refusal::Invalid,
        })?;
        let claims = data.claims;
        let matched_audience = match &claims.aud {
            Audience::One(value) => value == &self.audience,
            Audience::Many(values) => values.iter().any(|value| value == &self.audience),
        };
        if !matched_audience || claims.iss != ISSUER || !bounded(&claims.sub, 256) {
            return Err(Refusal::Invalid);
        }
        validate_time(claims.exp, claims.nbf, wall_now()?)?;
        if !fresh(self.obtained_at, Instant::now()) {
            return Err(Refusal::KeysUnavailable);
        }
        Ok(VerifiedSubject {
            subject: claims.sub,
            #[cfg(feature = "sign-in-staging")]
            expires_at: claims.exp,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_incumbent_time_boundaries() {
        assert_eq!(validate_time(94, None, 100), Err(Refusal::Expired));
        assert_eq!(validate_time(95, None, 100), Err(Refusal::Expired));
        assert_eq!(validate_time(96, Some(105), 100), Ok(()));
        assert_eq!(validate_time(96, Some(106), 100), Err(Refusal::Invalid));
        assert_eq!(
            validate_time(MAX_SAFE_INTEGER + 1, None, 100),
            Err(Refusal::Invalid)
        );
        let now = Instant::now();
        assert!(fresh(now, now));
        assert!(!fresh(now, now + MAX_KEY_AGE));
        assert!(!fresh(now + Duration::from_secs(1), now));
    }
}
