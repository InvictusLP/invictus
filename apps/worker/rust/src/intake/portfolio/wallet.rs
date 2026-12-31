//! The job of a newly followed wallet.
use crate::intake::*;

pub(super) fn hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(in crate::intake) fn amount(text: &str) -> bool {
    const MAX: &str =
        "115792089237316195423570985008687907853269984665640564039457584007913129639935";
    !text.is_empty()
        && (text.len() < MAX.len() || text.len() == MAX.len() && text <= MAX)
        && text.bytes().all(|c| c.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'))
}

fn address(job: &queue::Job) -> Result<String, Error> {
    if job.kind() != "wallet-backfill"
        || !matches!(admit("wallet.added",Some(job.payload())),Ok(Admitted::Wallet(key)) if key==job.key())
    {
        return Err(Error::InvalidConfig);
    }
    let payload: serde_json::Value =
        serde_json::from_str(job.payload()).map_err(|_| Error::InvalidConfig)?;
    let address = payload["wallet"]
        .as_str()
        .and_then(|s| s.strip_prefix("evm:0x"))
        .ok_or(Error::InvalidConfig)?
        .to_ascii_lowercase();
    if !hex(&address, 40) {
        return Err(Error::InvalidConfig);
    }
    Ok(address)
}

impl Intake {
    /// The indexer finds a new wallet's positions, and each then becomes due by itself.
    pub async fn wallet_added(&self, job: &queue::Job) -> Result<(), Error> {
        address(job)?;
        self.complete(job, async |_| Ok(())).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_are_canonical_unsigned_evm_words() {
        assert!(amount("0"));
        assert!(amount("1461501637330902918203684832716283019655932542976"));
        for bad in [
            "-1",
            "00",
            "1e18",
            "1.0",
            "",
            "115792089237316195423570985008687907853269984665640564039457584007913129639936",
        ] {
            assert!(!amount(bad));
        }
    }
}
