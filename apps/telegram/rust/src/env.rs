use axum::http::HeaderValue;
use invictus_telegram::admission::Admission;
use std::{env, time::Duration};
use url::{Host, Url};

pub struct Config {
    pub host: String,
    pub port: u16,
    pub admission: Admission,
    pub api: Url,
    pub bearer: HeaderValue,
    pub bot: Option<String>,
    pub timeout: Duration,
    pub poll: Duration,
    pub web: Url,
}

fn origin(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Url::parse(&url.origin().ascii_serialization()).ok()
}

pub fn public(url: &Url) -> bool {
    matches!(url.host(), Some(Host::Domain(name)) if name.contains('.') && ![".localhost",".local",".internal",".test",".invalid",".lan"].iter().any(|suffix|name.trim_end_matches('.').ends_with(suffix)))
}

fn valid_bot(value: &str) -> bool {
    value.split_once(':').is_some_and(|(id, token)| {
        (3..=20).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_digit())
            && (30..=64).contains(&token.len())
            && token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    })
}

fn number(value: &str, lo: u32, hi: u32) -> Option<u32> {
    let n = value.trim().parse::<f64>().ok()?;
    (n.fract() == 0. && n >= lo.into() && n <= hi.into()).then_some(n as u32)
}

fn read<T>(
    invalid: &mut Vec<&'static str>,
    name: &'static str,
    default: &str,
    parse: impl FnOnce(&str) -> Option<T>,
) -> Option<T> {
    let result = match env::var(name) {
        Ok(value) => parse(&value),
        Err(env::VarError::NotPresent) => parse(default),
        Err(_) => None,
    };
    if result.is_none() {
        invalid.push(name)
    }
    result
}

pub fn load() -> Result<Config, String> {
    let mut bad = Vec::new();
    let port = read(&mut bad, "TELEGRAM_PORT", "8082", |v| number(v, 1, 65535));
    let host = read(&mut bad, "TELEGRAM_HOST", "0.0.0.0", |v| {
        (!v.is_empty()).then(|| v.to_owned())
    });
    let admission = read(&mut bad, "TELEGRAM_WEBHOOK_SECRET", "", |v| {
        Admission::new(v.as_bytes()).ok()
    });
    let api = read(&mut bad, "API_INTERNAL_URL", "", origin);
    let timeout = read(&mut bad, "API_TIMEOUT_MS", "5000", |v| {
        number(v, 500, 30000)
    });
    let bot = read(&mut bad, "TELEGRAM_BOT_TOKEN", "", |v| {
        (v.is_empty() || valid_bot(v)).then(|| v.to_owned())
    });
    let poll = read(&mut bad, "DELIVERY_POLL_MS", "5000", |v| {
        number(v, 1000, 300000)
    });
    let bearer = read(&mut bad, "SERVICE_TOKEN", "", |v| {
        if v.len() < 32 || !v.bytes().all(|b| b.is_ascii_graphic()) {
            return None;
        }
        let mut value = HeaderValue::from_str(&format!("Bearer {v}")).ok()?;
        value.set_sensitive(true);
        Some(value)
    });
    let environment = read(&mut bad, "INVICTUS_ENV", "", |v| {
        matches!(v, "local" | "staging" | "production").then_some(())
    });
    let web = read(&mut bad, "WEB_PUBLIC_ORIGIN", "", |v| {
        let u = origin(v)?;
        ((!public(&u) || u.scheme() == "https")
            && v.strip_suffix('/').unwrap_or(v) == u.origin().ascii_serialization())
        .then_some(u)
    });
    let (
        Some(port),
        Some(host),
        Some(admission),
        Some(api),
        Some(timeout),
        Some(bot),
        Some(poll),
        Some(bearer),
        Some(()),
        Some(web),
    ) = (
        port,
        host,
        admission,
        api,
        timeout,
        bot,
        poll,
        bearer,
        environment,
        web,
    )
    else {
        return Err(format!(
            "Environment missing or invalid: {}",
            bad.join(", ")
        ));
    };
    Ok(Config {
        host,
        port: port as u16,
        admission,
        api,
        bearer,
        bot: (!bot.is_empty()).then_some(bot),
        timeout: Duration::from_millis(timeout.into()),
        poll: Duration::from_millis(poll.into()),
        web,
    })
}
