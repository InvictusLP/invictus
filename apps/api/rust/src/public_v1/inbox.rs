//! `GET /v1/me/inbox`: an account's notifications, newest first, with how many are unread.
use axum::{
    extract::{RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use super::{
    ReadError,
    account::{self, Caller, Page},
    body::{self, Shape, required},
    document::is_public_id,
    http::Problem,
    input::Input,
    store::{Param, Statement, parse},
    unix_seconds,
    write::{self, Route, Sent, Write},
};

const OWNED: &str = "principal_id = nullif(current_setting('app.principal_id', true), '')::uuid";
/// Where a notification with no usable link leads: the web's own alerts page.
const FALLBACK: &str = "/alerts";
const MAX_HREF: usize = 300;

struct Query {
    unread: bool,
    page: Page,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let unread = input.choice("unread", &["true"], None).is_some();
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 50, 20);
    input.finish()?;
    let page = Page::new(cursor.as_deref(), limit)?;
    Ok(Query { unread, page })
}

#[derive(Deserialize)]
struct Row {
    id: String,
    kind: String,
    title: String,
    subject: Option<String>,
    href: Option<String>,
    at: u64,
    read: bool,
}

#[derive(Deserialize)]
struct Unread {
    n: u64,
}

fn unread() -> String {
    format!("SELECT count(*)::int AS n FROM alert.notifications WHERE {OWNED} AND read_at IS NULL")
}

/// `/` but not `//`, which a browser reads as another host.
fn is_local(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("//")
}

/// A stored link as a path of the web's own origin. It is resolved as the browser does before it is trusted, since
/// `/\host` or a tab in the text can name another one.
fn internal(href: Option<&str>, origin: &Url) -> String {
    let resolved = || {
        let units: Vec<u16> = href?.encode_utf16().take(MAX_HREF).collect();
        let candidate = String::from_utf16_lossy(&units);
        let url = Some(candidate)
            .filter(|text| is_local(text))
            .and_then(|text| origin.join(&text).ok())
            .filter(|url| url.origin() == origin.origin())?;
        let path = url[url::Position::BeforePath..].to_owned();
        (is_local(&path) && path.len() <= MAX_HREF).then_some(path)
    };
    resolved().unwrap_or_else(|| FALLBACK.to_owned())
}

/// `type:id` as stored; none is the account itself.
pub(super) fn subject(text: &str) -> Result<Value, ReadError> {
    let (kind, id) = text.split_once(':').ok_or(ReadError::InvalidOutput)?;
    Ok(json!({"type": kind, "id": id}))
}

async fn read(state: super::State, caller: Caller, query: Query) -> Result<Value, ReadError> {
    let only = if query.unread {
        "AND read_at IS NULL"
    } else {
        ""
    };
    let priority = if state.telegram.is_some() {
        "read_at IS NOT NULL,"
    } else {
        ""
    };
    let list = format!(
        "SELECT public_id AS id, kind, title, subject, href, extract(epoch FROM created_at)::bigint AS at,
           read_at IS NOT NULL AS read
         FROM alert.notifications WHERE {OWNED} {only}
         ORDER BY {priority} created_at DESC, id DESC LIMIT $1::bigint OFFSET $2::bigint"
    );
    let params: Vec<Param> = query.page.params();
    let statements = [
        Statement::new(list, params),
        Statement::new(unread(), Vec::new()),
    ];
    let [rows, unread] = state.store.read_as(&caller, statements).await?;
    let mut rows: Vec<Row> = parse(&rows)?;
    let Unread { n } = parse(&unread)?.pop().ok_or(ReadError::InvalidOutput)?;
    let next = query.page.cut(&mut rows);
    let items = rows
        .iter()
        .map(|row| {
            Ok(json!({
                "id": row.id,
                "kind": row.kind,
                "title": row.title,
                "subject": row.subject.as_deref().map(subject).transpose()?,
                "href": internal(row.href.as_deref(), &state.web),
                "at": row.at,
                "read": row.read,
            }))
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    Ok(json!({"items": items, "unread": n, "nextCursor": next, "asOf": unix_seconds()?}))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listInbox", query, read).await
}

/// Some notifications by id, or all of them.
const READ: Shape = Shape::Either(&[
    Shape::Closed(&[required(
        "ids",
        Shape::List(&Shape::Like(is_public_id, "not a public id"), 1, 50),
    )]),
    Shape::Closed(&[required("all", Shape::True)]),
]);

#[derive(Deserialize)]
struct Which {
    ids: Option<Vec<String>>,
}

/// Marks what is unread as read, so reading again changes nothing.
async fn mark(_: &super::State, write: &mut Write, which: Which) -> Result<Value, ReadError> {
    let (only, params) = match which.ids {
        Some(ids) => ("AND public_id = ANY($1::text[])", vec![Param::Texts(ids)]),
        None => ("", Vec::new()),
    };
    let sql = format!(
        "UPDATE alert.notifications SET read_at = now() WHERE {OWNED} AND read_at IS NULL {only}"
    );
    write.run(&sql, params).await?;
    let left: Option<Unread> = write.first(&unread(), Vec::new()).await?;
    let Unread { n } = left.ok_or(ReadError::InvalidOutput)?;
    Ok(json!({"unread": n}))
}

pub(super) async fn mark_read(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("markInboxRead", "patch /v1/me/inbox", StatusCode::OK);
    write::answer(state, sent, route, |_, sent| body::take(sent, &READ), mark).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_stays_on_the_web_origin_or_leads_to_the_alerts() {
        let origin = Url::parse("https://app.invictus.test").unwrap();
        let shown = |href: &str| internal(Some(href), &origin);
        assert_eq!(shown("/pools/base?tab=1#x"), "/pools/base?tab=1#x");
        assert_eq!(shown("/a/../b"), "/b");
        for bad in [
            "",
            "//evil.test",
            "/\\evil.test",
            "/\t/evil.test",
            "https://evil.test",
            "javascript:alert(1)",
            "/.//evil.test",
        ] {
            assert_eq!(shown(bad), FALLBACK, "{bad:?}");
        }
        assert_eq!(internal(None, &origin), FALLBACK);
        assert_eq!(shown(&format!("/{}", "é".repeat(200))), FALLBACK);
    }
}
