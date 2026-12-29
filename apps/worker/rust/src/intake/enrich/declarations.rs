//! Token display adapters use the same URLs and bounds as the TypeScript worker.
//! Declarations are untrusted text. Only static provider origins are ever requested.
use crate::intake::*;
use alloy_primitives::Address;
use invictus_providers::http::{Client, Request};
use serde_json::{Value, json};
use url::Url;

#[derive(Clone, Copy)]
enum Source {
    Gecko,
    Trust,
}

impl Source {
    fn request(self, chain: &str, address: &str) -> Option<Request> {
        let network = match chain {
            "ethereum" => "eth",
            "base" | "bsc" | "arc" | "robinhood" | "hyperevm" | "solana" => chain,
            _ => return None,
        };
        let evm = if chain == "solana" {
            let mut bytes = [0; 32];
            if !(32..=44).contains(&address.len())
                || bs58::decode(address).onto(&mut bytes).ok() != Some(32)
            {
                return None;
            }
            None
        } else {
            Some(address.parse::<Address>().ok()?)
        };
        match self {
            Self::Gecko => Some(providers::request(
                format!(
                    "https://api.geckoterminal.com/api/v2/networks/{network}/tokens/{address}/info"
                ),
                &["application/json"],
                1 << 20,
            )),
            Self::Trust => {
                let folder = match chain {
                    "bsc" => "smartchain",
                    "ethereum" | "base" | "solana" => chain,
                    _ => return None,
                };
                let token = evm.map_or_else(|| address.to_owned(), |a| a.to_checksum(None));
                Some(providers::request(
                    format!(
                        "https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/{folder}/assets/{token}/info.json"
                    ),
                    &["text/plain", "application/json"],
                    1 << 20,
                ))
            }
        }
    }

    fn answer(self, status: u16, body: &[u8], at: i64) -> DisplayAnswer {
        if status == 429 || (500..600).contains(&status) {
            return DisplayAnswer::Transient;
        }
        if !(200..300).contains(&status) {
            return DisplayAnswer::NotFound;
        }
        let bytes = body.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(body);
        let Some(extra) = serde_json::from_slice(bytes)
            .ok()
            .and_then(|v: Value| self.parse(&v))
        else {
            return DisplayAnswer::NothingDeclared;
        };
        DisplayAnswer::Observed { at, extra }
    }

    async fn read(self, client: &Client, chain: &str, address: &str) -> DisplayAnswer {
        let Some(request) = self.request(chain, address) else {
            return DisplayAnswer::UnsupportedChain;
        };
        match client.guarded_fetch(request).await {
            Ok(response) => self.answer(
                response.status,
                &response.body,
                time::OffsetDateTime::now_utc().unix_timestamp(),
            ),
            Err(_) => DisplayAnswer::Transient,
        }
    }

    fn parse(self, value: &Value) -> Option<Value> {
        let attrs = match self {
            Self::Trust => value,
            Self::Gecko => &value["data"]["attributes"],
        };
        attrs.as_object()?;
        let mut links = Vec::new();
        let mut socials = Vec::new();
        let description = string(&attrs["description"], 20000)?
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.encode_utf16().count() <= 2000);
        match self {
            Self::Gecko => {
                for site in list(&attrs["websites"])? {
                    if let Some(site) = https(string(site, 500)??) {
                        links.push(website(&site));
                    }
                }
                for (key, label, base) in [
                    ("twitter_handle", "X", "https://x.com/"),
                    ("telegram_handle", "Telegram", "https://t.me/"),
                ] {
                    if let Some(name) = string(&attrs[key], 363)? {
                        if !handle(name) {
                            return None;
                        }
                        socials.push(json!({"label":label,"url":format!("{base}{name}")}));
                    }
                }
            }
            Self::Trust => {
                if let Some(site) = string(&attrs["website"], 500)?.and_then(https) {
                    links.push(website(&site))
                }
                for link in list(&attrs["links"])? {
                    let name = string(&link["name"], 40)??.to_lowercase();
                    let Some(url) = https(string(&link["url"], 500)??) else {
                        continue;
                    };
                    let label = match name.as_str() {
                        "twitter" | "x" => "X",
                        "telegram" => "Telegram",
                        _ => {
                            links.push(json!({"label":name,"url":url.as_str()}));
                            continue;
                        }
                    };
                    socials.push(json!({"label":label,"url":url.as_str()}));
                }
            }
        }
        if description.is_none() && links.is_empty() && socials.is_empty() {
            return None;
        }
        links.truncate(16);
        let mut extra = json!({"links":links,"socials":socials});
        if let Some(text) = description {
            extra["description"] = json!(text)
        }
        Some(extra)
    }
}

fn string(value: &Value, max: usize) -> Option<Option<&str>> {
    if value.is_null() {
        return Some(None);
    }
    let s = value.as_str()?;
    (s.encode_utf16().count() <= max && !s.contains('\0')).then_some(Some(s))
}

fn list(value: &Value) -> Option<&[Value]> {
    if value.is_null() {
        return Some(&[]);
    }
    let rows = value.as_array()?;
    (rows.len() <= 50).then_some(rows)
}

fn handle(s: &str) -> bool {
    s.split('/').enumerate().all(|(i, part)| {
        i <= 3
            && !part.is_empty()
            && part.len() <= if i == 0 { 60 } else { 100 }
            && part.bytes().all(|c| {
                c.is_ascii_alphanumeric() || b"_.-".contains(&c) || (i != 0 && b"?=&".contains(&c))
            })
    })
}

fn https(s: &str) -> Option<Url> {
    let url = Url::parse(s).ok()?;
    (url.scheme() == "https" && url.as_str().len() <= 500).then_some(url)
}

fn website(url: &Url) -> Value {
    let host = url
        .host_str()
        .unwrap_or_default()
        .chars()
        .take(40)
        .collect::<String>();
    json!({"label":host,"url":url.as_str()})
}

pub(in crate::intake) async fn read(client: &Client, chain: &str, address: &str) -> DisplayAnswers {
    let (geckoterminal, trust_wallet) = tokio::join!(
        Source::Gecko.read(client, chain, address),
        Source::Trust.read(client, chain, address)
    );
    DisplayAnswers {
        geckoterminal,
        trust_wallet,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requests_and_results_match_typescript() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../tests/fixtures/display.json")).unwrap();
        for case in cases {
            let source = if case["source"] == "gecko" {
                Source::Gecko
            } else {
                Source::Trust
            };
            let request = source.request(
                case["chain"].as_str().unwrap(),
                case["address"].as_str().unwrap(),
            );
            assert_eq!(
                json!(
                    request
                        .as_ref()
                        .map(|r| json!({"url":r.url,"limit":r.max_bytes,"types":r.content_types}))
                ),
                case["request"]
            );
            if request.is_none() {
                continue;
            }
            let answer = source.answer(
                case["status"].as_u64().unwrap() as u16,
                case["body"].to_string().as_bytes(),
                1700000000,
            );
            assert_eq!(
                json!(matches!(answer, DisplayAnswer::Transient)),
                case["transient"]
            );
            let value = if let DisplayAnswer::Observed { extra, .. } = answer {
                extra
            } else {
                Value::Null
            };
            assert_eq!(value, case["expected"]);
        }
    }
}
