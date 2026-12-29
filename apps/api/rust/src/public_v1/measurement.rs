use serde::Serialize;

use super::ReadError;

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Measured<T> {
    Exact { value: T, observed_at: u64 },
    Stale { value: T, observed_at: u64 },
    Unavailable { reason: String },
}

impl<T> Measured<T> {
    /// The same reading of another value.
    pub(super) fn map<U>(
        self,
        to: impl FnOnce(T) -> Result<U, ReadError>,
    ) -> Result<Measured<U>, ReadError> {
        Ok(match self {
            Self::Exact { value, observed_at } => Measured::Exact {
                value: to(value)?,
                observed_at,
            },
            Self::Stale { value, observed_at } => Measured::Stale {
                value: to(value)?,
                observed_at,
            },
            Self::Unavailable { reason } => Measured::Unavailable { reason },
        })
    }
}

#[derive(Clone, Copy)]
pub(super) struct Freshness {
    pub(super) now: u64,
    stale_after: u64,
}

impl Freshness {
    pub(super) fn new(now: i64, stale_after: u64) -> Result<Self, ReadError> {
        Ok(Self {
            now: nonnegative_integer(now)?,
            stale_after,
        })
    }

    pub(super) fn seen<T>(
        self,
        value: T,
        at: i64,
        force_stale: bool,
    ) -> Result<Measured<T>, ReadError> {
        let observed_at = nonnegative_integer(at)?;
        Ok(
            if force_stale || self.now.saturating_sub(observed_at) > self.stale_after {
                Measured::Stale { value, observed_at }
            } else {
                Measured::Exact { value, observed_at }
            },
        )
    }
}

pub(super) fn nonnegative_integer(number: i64) -> Result<u64, ReadError> {
    u64::try_from(number)
        .ok()
        .filter(|value| *value <= MAX_SAFE_INTEGER)
        .ok_or(ReadError::InvalidOutput)
}

pub(super) fn bounded_text(text: &str, max: usize) -> Result<(), ReadError> {
    if text.is_empty() || text.encode_utf16().count() > max {
        return Err(ReadError::InvalidOutput);
    }
    Ok(())
}

/// `^-?[0-9]+(\.[0-9]+)?$`
pub(super) fn is_decimal(text: &str) -> bool {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    unsigned.split_once('.').map_or_else(
        || digits(unsigned),
        |(whole, fraction)| digits(whole) && digits(fraction),
    )
}

pub(super) fn decimal(text: &str) -> Result<String, ReadError> {
    if text.len() > 80 || !is_decimal(text) {
        return Err(ReadError::InvalidOutput);
    }
    Ok(text.to_owned())
}

pub(super) fn unavailable<T>(reason: &str) -> Result<Measured<T>, ReadError> {
    bounded_text(reason, 200)?;
    Ok(Measured::Unavailable {
        reason: reason.to_owned(),
    })
}
