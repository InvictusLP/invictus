//! Select the first usable response in allocation order. The transport supplies only
//! successful JSON responses from guarded fetch, or None on refusal and HTTP errors.
use crate::intake::*;
use serde_json::value::RawValue;
use std::collections::BTreeMap;

type Fields = BTreeMap<String, Box<RawValue>>;
type Rates = BTreeMap<String, String>;

#[derive(Clone, Copy, Debug)]
pub enum Feed {
    ExchangeRate,
    Frankfurter,
    ExchangeApi,
    Mirror,
}

impl Feed {
    pub(in crate::intake) fn url(self, currencies: &[String]) -> String {
        match self {
            Self::ExchangeRate => "https://open.er-api.com/v6/latest/USD".into(),
            Self::Frankfurter => format!("https://api.frankfurter.dev/v1/latest?base=USD&symbols={}",currencies.join(",")),
            Self::ExchangeApi => "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json".into(),
            Self::Mirror => "https://latest.currency-api.pages.dev/v1/currencies/usd.json".into(),
        }
    }
}

fn text(raw: &RawValue) -> Option<String> {
    let s = raw.get();
    match s.as_bytes().first()? {
        b'"' => serde_json::from_str(s).ok(),
        b'-' | b'0'..=b'9' => Some(s.to_owned()),
        _ => None,
    }
}

fn date(value: &str) -> Option<()> {
    if value.len() != 10
        || !value
            .bytes()
            .enumerate()
            .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
        || &value[4..5] != "-"
        || &value[7..8] != "-"
    {
        return None;
    }
    let year = value[..4].parse::<u16>().ok()?;
    let month = time::Month::try_from(value[5..7].parse::<u8>().ok()?).ok()?;
    time::Date::from_calendar_date(i32::from(year), month, value[8..].parse().ok()?).ok()?;
    Some(())
}

fn positive(rate: &str) -> bool {
    let digits =
        |s: &str, max| !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_digit());
    let mut split = rate.split('.');
    split.next().is_some_and(|n| digits(n, 15))
        && split.next().is_none_or(|n| digits(n, 18))
        && split.next().is_none()
        && rate.bytes().any(|c| matches!(c, b'1'..=b'9'))
}

fn table(feed: Feed, body: &str) -> Option<Rates> {
    if body.len() > 1048576 {
        return None;
    }
    let root: Fields = serde_json::from_str(body).ok()?;
    let field = |key: &str| text(root.get(key)?);
    let key = match feed {
        Feed::ExchangeRate => {
            if field("result")? != "success" || field("base_code")? != "USD" {
                return None;
            }
            let ts = field("time_last_update_unix")?;
            if ts.len() > 10
                || !ts.bytes().all(|b| b.is_ascii_digit())
                || !(1..=4102444800).contains(&ts.parse::<i64>().ok()?)
            {
                return None;
            }
            "rates"
        }
        Feed::Frankfurter => {
            if field("base")? != "USD" {
                return None;
            }
            date(&field("date")?)?;
            "rates"
        }
        Feed::ExchangeApi | Feed::Mirror => {
            date(&field("date")?)?;
            "usd"
        }
    };
    let map: Fields = serde_json::from_str(root.get(key)?.get()).ok()?;
    if map.len() > 1000 {
        return None;
    }
    let mut rates = Rates::new();
    for (code, raw) in map {
        let value = text(&raw)?;
        if code.encode_utf16().count() > 40 || value.encode_utf16().count() > 40 {
            return None;
        }
        rates.insert(code, value);
    }
    Some(rates)
}

async fn select(
    currencies: &[String],
    mut fetch: impl AsyncFnMut(Feed) -> Option<String>,
) -> Option<(&'static str, Rates)> {
    for feed in [
        Feed::ExchangeRate,
        Feed::Frankfurter,
        Feed::ExchangeApi,
        Feed::Mirror,
    ] {
        let Some(rates) = fetch(feed).await.and_then(|body| table(feed, &body)) else {
            continue;
        };
        let mut found = Rates::new();
        for currency in currencies {
            let key = match feed {
                Feed::ExchangeApi | Feed::Mirror => currency.to_ascii_lowercase(),
                _ => currency.clone(),
            };
            if let Some(rate) = rates.get(&key).filter(|r| positive(r)) {
                found.insert(currency.clone(), rate.clone());
            }
        }
        // A valid response with no requested rates still ends the exchange-api mirror loop.
        if !found.is_empty() || matches!(feed, Feed::ExchangeApi | Feed::Mirror) {
            let source = match feed {
                Feed::ExchangeRate => "exchangerate-api",
                Feed::Frankfurter => "frankfurter",
                _ => "exchange-api",
            };
            return (!found.is_empty()).then_some((source, found));
        }
    }
    None
}

impl Intake {
    pub async fn refresh_fx(
        &self,
        job: &queue::Job,
        settings: &serde_json::Value,
        currencies: &[String],
        now: impl Fn() -> i64,
        fetch: impl AsyncFnMut(Feed) -> Option<String>,
    ) -> Result<(&'static str, usize), Error> {
        job.check_tick("fx", 0, 1)?;
        if !(1..=32).contains(&currencies.len())
            || !currencies
                .iter()
                .all(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
        {
            return Err(Error::InvalidConfig);
        }
        let Some((source, rates)) =
            service::read_with_lease(self, job, settings, select(currencies, fetch)).await?
        else {
            self.fail(job, queue::Failure::Provider).await?;
            return Err(Error::NotReady);
        };
        let timestamp = now();
        if !(0..=253402300799).contains(&timestamp) {
            return Err(Error::InvalidConfig);
        }
        let rows = serde_json::to_string(&rates).map_err(|_| Error::InvalidConfig)?;
        self.complete(job,async |conn|{
            sqlx::query("INSERT INTO asset.fiat_rates(currency,rate,observed_at)
                SELECT key,value::numeric,to_timestamp($2::bigint) FROM jsonb_each_text($1::text::jsonb)
                ON CONFLICT(currency) DO UPDATE SET rate=excluded.rate,observed_at=excluded.observed_at
                WHERE asset.fiat_rates.observed_at<=excluded.observed_at")
                .bind(rows).bind(timestamp).execute(conn).await?;
            Ok((source,rates.len()))
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(serde::Deserialize)]
    struct Case {
        bodies: Vec<Option<String>>,
        urls: Vec<String>,
        rates: Rates,
        source: Option<String>,
    }
    #[tokio::test(flavor = "current_thread")]
    async fn typescript_source_selection_and_rate_text() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../tests/fixtures/fx.json")).unwrap();
        let currencies = ["EUR", "IDR", "JPY"].map(String::from);
        for case in cases {
            let mut bodies = case.bodies.into_iter();
            let mut urls = Vec::new();
            let answer = select(&currencies, async |feed| {
                urls.push(feed.url(&currencies));
                bodies.next().flatten()
            })
            .await;
            assert_eq!(urls, case.urls);
            assert_eq!(
                answer,
                case.source.as_deref().map(|source| (source, case.rates))
            );
        }
    }
}
