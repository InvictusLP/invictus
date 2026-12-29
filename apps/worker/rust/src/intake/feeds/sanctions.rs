//! A malformed publication or an older observation must never delist an address.
use crate::intake::*;
use std::collections::{BTreeMap, HashMap, HashSet};
use time::{OffsetDateTime, format_description::well_known::Rfc2822};

pub const LIST: &str = "https://www.treasury.gov/ofac/downloads/sdn.csv";
pub const COMMENTS: &str = "https://www.treasury.gov/ofac/downloads/sdn_comments.csv";
pub const MAX_BYTES: usize = 32 << 20;
pub struct File {
    pub body: String,
    pub publication: String,
}

#[derive(serde::Serialize)]
struct Address {
    vm: &'static str,
    address: String,
    entry: String,
}

fn canonical_stamp(text: &str) -> bool {
    let Ok(stamp) = OffsetDateTime::parse(text, &Rfc2822) else {
        return false;
    };
    let weekday = stamp.weekday().to_string();
    let month = stamp.month().to_string();
    text == format!(
        "{}, {:02} {} {:04} {:02}:{:02}:{:02} GMT",
        &weekday[..3],
        stamp.day(),
        &month[..3],
        stamp.year(),
        stamp.hour(),
        stamp.minute(),
        stamp.second()
    )
}

/// OFAC uses fixed widths and a mandatory EOF byte. Walk once, keeping only id and remarks.
/// Quotes must start a field, internal quotes double and embedded newlines stay inside quotes.
fn records(
    text: &str,
    width: usize,
    mut visit: impl FnMut(String, String) -> Option<()>,
) -> Option<()> {
    if text.len() > MAX_BYTES || text.contains('\0') {
        return None;
    }
    let mut csv = text.trim_end().strip_suffix('\u{1a}')?;
    let mut delimiter = None;
    while !csv.is_empty() {
        if csv.starts_with(['\r', '\n']) {
            let line = delimiter.get_or_insert_with(|| {
                if csv.starts_with("\r\n") {
                    "\r\n"
                } else if csv.starts_with('\r') {
                    "\r"
                } else {
                    "\n"
                }
            });
            csv = csv.strip_prefix(*line)?;
            continue;
        }
        let mut id = String::new();
        for column in 0..width {
            let mut value = String::new();
            if let Some(rest) = csv.strip_prefix('"') {
                csv = rest;
                loop {
                    let (part, rest) = csv.split_once('"')?;
                    value.push_str(part);
                    if let Some(more) = rest.strip_prefix('"') {
                        value.push('"');
                        csv = more;
                    } else {
                        csv = rest;
                        break;
                    }
                }
            } else {
                let end = csv.find([',', '\n', '\r', '"']).unwrap_or(csv.len());
                value.push_str(&csv[..end]);
                csv = &csv[end..];
            }
            if column + 1 == width {
                if !csv.is_empty() && !csv.starts_with(['\r', '\n']) {
                    return None;
                }
                visit(std::mem::take(&mut id), value)?;
            } else {
                if column == 0 {
                    id = value;
                }
                csv = csv.strip_prefix(',')?;
            }
        }
    }
    Some(())
}

fn addresses(main: &File, comments: &File) -> Option<Vec<Address>> {
    if main.publication != comments.publication || !canonical_stamp(&main.publication) {
        return None;
    }
    let mut extra = HashMap::<String, String>::new();
    records(&comments.body, 2, |id, part| {
        extra.entry(id).or_default().push_str(&part);
        Some(())
    })?;
    let mut seen = HashSet::new();
    let mut found = BTreeMap::new();
    records(&main.body, 12, |id, mut remarks| {
        if !seen.insert(id.clone()) {
            return None;
        }
        if let Some(part) = extra.remove(&id) {
            remarks.push_str(&part);
        }
        for candidate in remarks.split("Digital Currency Address - ").skip(1) {
            let Some((chain, rest)) = candidate.split_once(' ') else {
                continue;
            };
            if !chain
                .bytes()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            {
                continue;
            }
            let text = rest
                .split(|c: char| c.is_whitespace() || c == ';')
                .next()?
                .trim_end_matches(['.', ',']);
            let (vm, address) = if text.starts_with("0x")
                && text.len() == 42
                && text[2..].bytes().all(|c| c.is_ascii_hexdigit())
            {
                ("evm", text[2..].to_ascii_lowercase())
            } else if text.starts_with("0x")
                || text.starts_with("0X")
                || matches!(chain, "ETH" | "ETC" | "BSC" | "MATIC" | "AVAX")
            {
                return None;
            } else {
                let mut bytes = [0u8; 32];
                if text.len() > 44 || bs58::decode(text).onto(&mut bytes).ok() != Some(32) {
                    if chain == "SOL" {
                        return None;
                    }
                    continue;
                }
                use std::fmt::Write;
                let mut hex = String::with_capacity(64);
                for byte in bytes {
                    write!(hex, "{byte:02x}").ok()?;
                }
                ("svm", hex)
            };
            found.insert((vm, address), format!("SDN {id}"));
        }
        Some(())
    })?;
    if found.is_empty() {
        return None;
    }
    Some(
        found
            .into_iter()
            .map(|((vm, address), entry)| Address { vm, address, entry })
            .collect(),
    )
}

impl Intake {
    /// Fetch returns only a bounded status-200 file with a Last-Modified header through guarded HTTP.
    pub async fn sanctions(
        &self,
        job: &queue::Job,
        settings: &serde_json::Value,
        now_ms: i64,
        mut fetch: impl AsyncFnMut(&'static str) -> Option<File>,
    ) -> Result<bool, Error> {
        job.check_tick("sanctions", now_ms, 1)?;
        let list = service::read_with_lease(self, job, settings, async {
            let main = fetch(LIST).await?;
            let comments = fetch(COMMENTS).await?;
            addresses(&main, &comments)
        })
        .await?;
        let Some(list) = list else {
            self.fail(job, queue::Failure::Provider).await?;
            return Err(Error::NotReady);
        };
        let payload = serde_json::to_string(&list).map_err(|_| Error::InvalidConfig)?;
        self.complete(job, async |conn| {
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtext('compliance.sanctioned_addresses'))",
            )
            .execute(&mut *conn)
            .await?;
            let applied: bool = sqlx::query_scalar(include_str!("replace_list.sql"))
                .bind(payload)
                .bind(now_ms)
                .fetch_one(conn)
                .await?;
            Ok(applied)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn publication_and_address_vectors_match_typescript() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../tests/fixtures/sanctions.json")).unwrap();
        for case in cases {
            let main = File {
                body: case["csv"].as_str().unwrap().to_owned(),
                publication: "Sat, 10 Jan 2026 12:34:56 GMT".into(),
            };
            let comments = File {
                body: case["comments"].as_str().unwrap().to_owned(),
                publication: case["stamp"].as_str().unwrap_or_default().to_owned(),
            };
            assert_eq!(
                serde_json::to_value(addresses(&main, &comments)).unwrap(),
                case["expected"]
            );
        }
    }
}
