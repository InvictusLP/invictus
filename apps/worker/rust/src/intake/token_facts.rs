//! ERC-20 contract reads are injected. One ordered Multicall batch per page, then one fenced write.
use super::*;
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
            serde_json::from_str(include_str!("../../tests/fixtures/token-facts.json")).unwrap();
        let mut cursor = TokenCursor::default();
        for expected in fixture["results"].as_array().unwrap() {
            let ids: Vec<_> = (1..=5).filter(|id| cursor.eligible(*id, 2)).collect();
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
                    let text = |i| {
                        bytes(i).map(|raw| {
                            String::from_utf8(raw)
                                .unwrap()
                                .trim_end_matches('\0')
                                .to_owned()
                        })
                    };
                    Answer {
                        name: text(0),
                        symbol: text(1),
                        decimals: bytes(2).map(|raw| raw[31]),
                    }
                })
                .collect();
            let facts = Facts::collect(&ids, answers).unwrap();
            cursor.advance(5, &facts);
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
