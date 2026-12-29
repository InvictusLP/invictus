//! ERC-20 contract reads are injected. One ordered Multicall batch per page, then one fenced write.
use crate::intake::*;
use std::collections::HashMap;

#[derive(Default)]
pub struct TokenCursor {
    after: i64,
    failures: HashMap<i64, u8>,
}

pub struct Answer {
    pub name: Option<String>,
    pub symbol: Option<String>,
    pub decimals: Option<u8>,
}

/// ERC-20 name(), symbol(), decimals(), in Multicall member order.
pub const SELECTORS: [[u8; 4]; 3] = [
    [0x06, 0xfd, 0xde, 0x03],
    [0x95, 0xd8, 0x9b, 0x41],
    [0x31, 0x3c, 0xe5, 0x67],
];

pub(in crate::intake) fn word(data: &[u8]) -> Option<usize> {
    let (prefix, suffix) = data.get(..32)?.split_at(32 - size_of::<usize>());
    if prefix.iter().any(|b| *b != 0) {
        return None;
    }
    Some(usize::from_be_bytes(suffix.try_into().ok()?))
}

fn text(data: &[u8], max: usize) -> Option<String> {
    let bytes = if data.len() == 32 {
        data.split(|b| *b == 0).next()?
    } else {
        let tail = data.get(word(data)?..)?;
        tail.get(32..)?.get(..word(tail)?)?
    };
    let text = String::from_utf8_lossy(bytes);
    clean(Some(text.trim_start_matches('\u{feff}').to_owned()), max)
}

impl Answer {
    /// Decode one group without treating failed calls as zero or interpreting a wide word as a byte.
    pub fn decode([name, symbol, decimals]: [Option<&[u8]>; 3]) -> Self {
        Self {
            name: name.and_then(|data| text(data, 100)),
            symbol: symbol.and_then(|data| text(data, 40)),
            decimals: decimals
                .filter(|data| data.len() == 32)
                .and_then(word)
                .and_then(|n| u8::try_from(n).ok()),
        }
    }
}

pub struct Report {
    pub taken: usize,
    pub stored: u64,
    pub unreadable: usize,
}

fn clean(input: Option<String>, max: usize) -> Option<String> {
    let s = input.as_deref()?.trim();
    (!s.is_empty() && s.encode_utf16().count() <= max && !s.bytes().any(|b| b < 32 || b == 127))
        .then(|| s.to_owned())
}

#[derive(Default)]
struct Facts {
    ids: Vec<i64>,
    decimals: Vec<i16>,
    symbols: Vec<Option<String>>,
    names: Vec<Option<String>>,
    unreadable: Vec<i64>,
}

impl Facts {
    fn collect(ids: &[i64], answers: Vec<Answer>) -> Result<Self, Error> {
        if answers.len() != ids.len() {
            return Err(Error::InvalidConfig);
        }
        let mut facts = Self::default();
        for (&id, answer) in ids.iter().zip(answers) {
            match answer.decimals {
                Some(places @ 0..=36) => {
                    facts.ids.push(id);
                    facts.decimals.push(places.into());
                    facts.symbols.push(clean(answer.symbol, 40));
                    facts.names.push(clean(answer.name, 100));
                }
                _ => facts.unreadable.push(id),
            }
        }
        Ok(facts)
    }
}

impl TokenCursor {
    fn eligible(&self, id: i64, attempts: u8) -> bool {
        self.failures.get(&id).copied().unwrap_or(0) < attempts
    }

    fn advance(&mut self, after: i64, facts: &Facts) {
        for id in &facts.unreadable {
            *self.failures.entry(*id).or_default() += 1;
        }
        self.after = after;
    }

    /// Use one cursor per chain. The caller supplies the already decoded answers in address order.
    pub async fn run(
        &mut self,
        intake: &Intake,
        job: &queue::Job,
        batch: i32,
        attempts: u8,
        read: impl AsyncFnOnce(Vec<[u8; 20]>) -> Result<Vec<Answer>, Error>,
    ) -> Result<Report, Error> {
        if !(1..=1000).contains(&batch) || !(1..=100).contains(&attempts) {
            return Err(Error::InvalidConfig);
        }
        let chain = job.chain("token-metadata")?;
        let mut page: Vec<(i64, Vec<u8>)> = sqlx::query_as(
            "SELECT token_id,address::bytea FROM asset.tokens
             WHERE chain_no=(SELECT chain_no FROM network.chains WHERE caip2=$1)
               AND standard='erc20' AND decimals IS NULL AND token_id>$2
             ORDER BY token_id LIMIT $3",
        )
        .bind(chain)
        .bind(self.after)
        .bind(batch)
        .fetch_all(&intake.pool)
        .await?;
        let after = page.last().map_or(0, |row| row.0);
        page.retain(|(id, _)| self.eligible(*id, attempts));
        let mut ids = Vec::with_capacity(page.len());
        let mut addresses = Vec::with_capacity(page.len());
        for (id, address) in page {
            ids.push(id);
            addresses.push(address.try_into().map_err(|_| Error::InvalidConfig)?);
        }
        let answers = if addresses.is_empty() {
            Vec::new()
        } else {
            read(addresses).await?
        };
        let facts = Facts::collect(&ids, answers)?;
        let stored = intake
            .complete(job, async |conn| {
                if facts.ids.is_empty() {
                    return Ok(0);
                }
                Ok(sqlx::query(
                    "UPDATE asset.tokens t SET decimals=v.decimals,
                symbol=coalesce(t.symbol,v.symbol),name=coalesce(t.name,v.name)
                FROM unnest($1::bigint[],$2::smallint[],$3::text[],$4::text[])
                AS v(token_id,decimals,symbol,name)
                WHERE t.token_id=v.token_id AND t.decimals IS NULL",
                )
                .bind(&facts.ids)
                .bind(&facts.decimals)
                .bind(&facts.symbols)
                .bind(&facts.names)
                .execute(conn)
                .await?
                .rows_affected())
            })
            .await?;
        self.advance(after, &facts);
        Ok(Report {
            taken: ids.len(),
            stored,
            unreadable: facts.unreadable.len(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn typescript_token_facts() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/token-facts.json")).unwrap();
        let count = fixture["cases"].as_array().unwrap().len() as i64;
        assert_eq!(
            json!(SELECTORS.map(|s| format!("0x{:08x}", u32::from_be_bytes(s)))),
            fixture["selectors"]
        );
        let mut cursor = TokenCursor::default();
        for expected in fixture["results"].as_array().unwrap() {
            let ids: Vec<_> = (1..=count).filter(|id| cursor.eligible(*id, 2)).collect();
            let answers = ids
                .iter()
                .map(|id| {
                    let case = &fixture["cases"][(*id - 1) as usize];
                    let bytes = |i: usize| {
                        case[i]["data"].as_str().map(|hex| {
                            (2..hex.len())
                                .step_by(2)
                                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                                .collect::<Vec<_>>()
                        })
                    };
                    Answer::decode([
                        bytes(0).as_deref(),
                        bytes(1).as_deref(),
                        bytes(2).as_deref(),
                    ])
                })
                .collect();
            let facts = Facts::collect(&ids, answers).unwrap();
            cursor.advance(count, &facts);
            let rows:Vec<_>=facts.ids.iter().enumerate().map(|(i,id)|json!({
                "tokenId":id.to_string(),"decimals":facts.decimals[i],"symbol":facts.symbols[i],"name":facts.names[i]
            })).collect();
            assert_eq!(json!(rows), expected["facts"]);
            assert_eq!(json!(ids.len()), expected["report"]["taken"]);
            assert_eq!(
                json!(facts.unreadable.len()),
                expected["report"]["unreadable"]
            );
        }
    }
}
