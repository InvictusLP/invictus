use axum::{extract, http::HeaderMap, response::Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    ReadError, State, Store,
    http::{Policy, cached},
    store::{Statement, parse},
};

const POLICY: Policy = Policy {
    operation: "listAnnouncements",
    max_age: 300,
    stale: 3_600,
};

const READ: &str = include_str!("announcements.sql");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    version: Option<String>,
    as_of: u64,
    updates: Vec<SlideRow>,
    banners: Vec<BannerRow>,
}

#[derive(Deserialize)]
struct SlideRow {
    id: String,
    title: String,
    body: String,
    media_kind: Option<String>,
    media_url: Option<String>,
    poster_url: Option<String>,
    alt: Option<String>,
    link_label: Option<String>,
    link_url: Option<String>,
}

#[derive(Deserialize)]
struct BannerRow {
    id: String,
    level: Level,
    message: String,
    link_label: Option<String>,
    link_url: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    Info,
    Warning,
    Critical,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Announcements {
    version: String,
    as_of: u64,
    updates: Vec<Update>,
    banners: Vec<Banner>,
}

#[derive(Serialize)]
struct Update {
    id: String,
    title: String,
    body: String,
    media: Option<Media>,
    link: Option<Link>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Media {
    Image {
        url: String,
        alt: String,
    },
    Video {
        url: String,
        alt: String,
        poster: String,
    },
}

#[derive(Serialize)]
struct Banner {
    id: String,
    level: Level,
    message: String,
    link: Option<Link>,
}

#[derive(Serialize)]
struct Link {
    label: String,
    url: String,
}

fn within(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.encode_utf16().count())
}

fn web_url(value: String, local: bool) -> Result<String, ReadError> {
    if !within(&value, 1, 500)
        || value
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return Err(ReadError::InvalidOutput);
    }
    if local && value.starts_with('/') && !value.starts_with("//") {
        return Ok(value);
    }
    if value.starts_with("https://") {
        let parsed = url::Url::parse(&value).map_err(|_| ReadError::InvalidOutput)?;
        if parsed.has_host() && parsed.username().is_empty() && parsed.password().is_none() {
            return Ok(value);
        }
    }
    Err(ReadError::InvalidOutput)
}

fn link(label: Option<String>, url: Option<String>) -> Result<Option<Link>, ReadError> {
    match (label, url) {
        (None, None) => Ok(None),
        (Some(label), Some(url)) if within(&label, 1, 40) => Ok(Some(Link {
            label,
            url: web_url(url, true)?,
        })),
        _ => Err(ReadError::InvalidOutput),
    }
}

fn project(snapshot: Snapshot) -> Result<Announcements, ReadError> {
    let version = snapshot.version.unwrap_or_else(|| "0".into());
    if !within(&version, 1, 64)
        || snapshot.updates.len() > 12
        || snapshot.banners.len() > 3
        || snapshot.as_of > 9_007_199_254_740_991
    {
        return Err(ReadError::InvalidOutput);
    }
    let mut updates = Vec::new();
    for row in snapshot.updates {
        let alt = row.alt.unwrap_or_default();
        // Preserve the incumbent authoring/wire bounds distinction. A long slide is omitted, never cut.
        if !(within(&row.title, 1, 80) && within(&row.body, 1, 600) && within(&alt, 0, 160)) {
            continue;
        }
        if !within(&row.id, 1, 64) {
            return Err(ReadError::InvalidOutput);
        }
        let media = match (row.media_kind.as_deref(), row.media_url, row.poster_url) {
            (None, None, _) | (Some("video"), Some(_), None) => None,
            (Some("image"), Some(url), _) => Some(Media::Image {
                url: web_url(url, false)?,
                alt,
            }),
            (Some("video"), Some(url), Some(poster)) => Some(Media::Video {
                url: web_url(url, false)?,
                poster: web_url(poster, false)?,
                alt,
            }),
            _ => return Err(ReadError::InvalidOutput),
        };
        updates.push(Update {
            id: row.id,
            title: row.title,
            body: row.body,
            media,
            link: link(row.link_label, row.link_url)?,
        });
    }

    let mut banners = Vec::new();
    for row in snapshot.banners {
        if !within(&row.message, 1, 200) {
            continue;
        }
        if !within(&row.id, 1, 64) {
            return Err(ReadError::InvalidOutput);
        }
        banners.push(Banner {
            id: row.id,
            level: row.level,
            message: row.message,
            link: link(row.link_label, row.link_url)?,
        });
    }

    Ok(Announcements {
        version,
        as_of: snapshot.as_of,
        updates,
        banners,
    })
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    headers: HeaderMap,
) -> Response {
    let read = read(&state.store);
    cached(&state.cache, &headers, POLICY, &json!({}), read).await
}

#[derive(Deserialize)]
struct Row {
    snapshot: Snapshot,
}

async fn read(store: &Store) -> Result<Announcements, ReadError> {
    let [rows] = store.read([Statement::new(READ, Vec::new())]).await?;
    let row: Row = parse(&rows)?.pop().ok_or(ReadError::InvalidOutput)?;
    project(row.snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projected_content_is_not_an_arbitrary_browser_destination() {
        for value in [
            "//example.com/",
            "/\\example.com",
            "https://user@example.com",
            "https://",
            "https://example.com/a\n",
            "http://example.com",
            "javascript:alert(1)",
        ] {
            assert_eq!(web_url(value.into(), true), Err(ReadError::InvalidOutput));
        }
        assert!(web_url("/updates".into(), true).is_ok());
        assert!(web_url("/updates".into(), false).is_err());
        assert!(web_url("https://example.com/a?q=1".into(), false).is_ok());
        assert!(within(&"🧪".repeat(40), 1, 80));
        assert!(!within(&"🧪".repeat(41), 1, 80));
    }
}
