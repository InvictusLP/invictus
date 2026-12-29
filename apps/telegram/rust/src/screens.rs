//! All user-visible text. Only trusted markup is interpolated unescaped.
use crate::env::public;
use invictus_telegram::{
    delivery::Delivery,
    outcome::{LinkReport, StatusReport},
};
use serde_json::{Value, json};
use time::OffsetDateTime;
use url::Url;

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn callback(label: &str, data: &str) -> Value {
    json!({"text":label,"callback_data":data})
}
fn link(web: &Url, label: &str, path: &str) -> Value {
    json!({"text":label,"url":format!("{}{path}",web.origin().ascii_serialization())})
}

fn primary(mut button: Value) -> Value {
    button["style"] = json!("primary");
    button
}
fn screen(text: &str, rows: Vec<Vec<Value>>) -> Value {
    json!({"parse_mode":"HTML","text":text,"reply_markup":{"inline_keyboard":rows},"link_preview_options":{"is_disabled":true}})
}

fn account(web: &Url, text: &str, label: &str) -> Value {
    let refresh = callback("Refresh", "v1:home");
    if public(web) {
        screen(
            text,
            vec![
                vec![primary(link(web, label, "/"))],
                vec![refresh, callback("Help", "v1:help")],
            ],
        )
    } else {
        screen(
            &format!("{text}\nAccount: /"),
            vec![vec![refresh, callback("Help", "v1:help")]],
        )
    }
}

pub fn private_only(web: &Url) -> Value {
    let text = "Open a private chat with INVICTUS to get your alerts.";
    if public(web) {
        screen(text, vec![vec![primary(link(web, "Open INVICTUS", "/"))]])
    } else {
        json!({"text":format!("{text}\nINVICTUS: /")})
    }
}

pub fn help() -> Value {
    screen(
        "<b>How to use INVICTUS</b>\nOpen Account on the web to get a link code. Send it here to receive alerts.\nUse /menu to check your status.\nThe bot never holds or asks for your private key.",
        vec![vec![callback("Back", "v1:home")]],
    )
}

pub fn unknown(web: &Url) -> Value {
    account(
        web,
        "Use Refresh to check your link or Help to get started.",
        "Open INVICTUS",
    )
}

pub fn link_error(web: &Url, report: LinkReport) -> Value {
    match report {
        LinkReport::Invalid => account(
            web,
            "<b>That code no longer works</b>\nGet a new code in Account and send it here.",
            "Get a new code",
        ),
        LinkReport::Taken => account(
            web,
            "<b>This chat is already linked</b>\nCheck your linked account before trying again.",
            "Open INVICTUS",
        ),
        _ => account(
            web,
            "<b>We couldn’t confirm the link</b>\nRefresh to check your status or get a new code in Account.",
            "Open INVICTUS",
        ),
    }
}

pub fn home(web: &Url, status: StatusReport, linked: bool) -> Value {
    let mut text = if linked {
        "<b>You're connected</b>\nYour alerts will arrive here.\n"
    } else {
        "<b>INVICTUS</b>\n"
    }
    .to_owned();
    let count;
    match status {
        StatusReport::Counts {
            unread_alerts,
            active_rules,
        } => {
            count = unread_alerts;
            if !linked {
                text.push_str("This chat is linked.\n\n")
            }
            let plural = |n| if n == 1 { "" } else { "s" };
            text.push_str(&format!(
                "{unread_alerts} unread alert{} · {active_rules} active rule{}",
                plural(unread_alerts),
                plural(active_rules)
            ));
        }
        StatusReport::Unlinked if !linked => {
            return account(
                web,
                "<b>Welcome to INVICTUS</b>\nGet your alerts here. Open Account on the web and send your link code here.",
                "Connect my account",
            );
        }
        _ => {
            text.push_str("Your status is unavailable. Try again in a moment.");
            return screen(
                &text,
                vec![vec![
                    callback("Retry", "v1:home"),
                    callback("Help", "v1:help"),
                ]],
            );
        }
    }
    let mut rows = vec![vec![
        callback("Refresh", "v1:home"),
        callback("Help", "v1:help"),
    ]];
    if public(web) {
        rows.insert(
            0,
            vec![link(web, &format!("Alerts \u{b7} {count}"), "/alerts")],
        );
        rows.insert(0, vec![primary(link(web, "Open INVICTUS", "/"))])
    } else {
        text.push_str("\nINVICTUS: /\nAlerts: /alerts")
    }
    screen(&text, rows)
}

/// `15 Jan 2027, 08:00 UTC`: what a client without Telegram's own time format shows.
fn date(seconds: u64) -> Option<String> {
    let t = OffsetDateTime::from_unix_timestamp(seconds.try_into().ok()?).ok()?;
    let month = t.month().to_string();
    Some(format!(
        "{:02} {} {}, {:02}:{:02} UTC",
        t.day(),
        &month[..3],
        t.year(),
        t.hour(),
        t.minute()
    ))
}

pub fn delivery(web: &Url, item: &Delivery, plain: bool) -> Value {
    let mut body =
        json!({"chat_id":item.telegram_user(),"link_preview_options":{"is_disabled":true}});
    let mut suffix = String::new();
    if let Some(path) = item.href() {
        if public(web) && !plain {
            body["reply_markup"] = json!({"inline_keyboard":[[primary(link(web,if path.starts_with("/positions"){"View position"}else{"View in INVICTUS"},path))]]});
        } else if public(web) {
            suffix = format!("\n{}{path}", web.origin().ascii_serialization())
        } else {
            suffix = format!("\n{path}")
        }
    }
    let date = date(item.created_at());
    let saved = date
        .as_ref()
        .map_or(String::new(), |s| format!("\n\nSaved {s}"));
    let limit = 4096 - suffix.chars().count() - saved.chars().count();
    let mut text = item.text().to_owned();
    if let Some((end, _)) = text.char_indices().nth(limit - 1)
        && text.chars().count() > limit
    {
        text.truncate(end);
        text.push('…');
    }
    if plain {
        text.push_str(&suffix);
        text.push_str(&saved)
    } else {
        body["parse_mode"] = json!("HTML");
        let (title, details) = text.split_at(text.find('\n').unwrap_or(text.len()));
        text = format!(
            "<b>{}</b>{}{}",
            escape(title),
            escape(details),
            escape(&suffix)
        );
        if let Some(date) = date {
            text.push_str(&format!(
                "\n\nSaved <tg-time unix=\"{}\" format=\"Dt\">{date}</tg-time>",
                item.created_at()
            ));
        }
    }
    body["text"] = json!(text);
    body
}

pub fn setup(web: &Url) -> [(&'static str, Value); 4] {
    [
        (
            "setMyCommands",
            json!({"commands":[
                {"command":"start","description":"Link your account or open home"},
                {"command":"menu","description":"Open home"},
                {"command":"status","description":"Check alerts and rules"},
                {"command":"help","description":"Learn how to get alerts"}
            ]}),
        ),
        (
            "setMyDescription",
            json!({"description":"Get your INVICTUS alerts and operation updates here. Open Account in INVICTUS to link this chat."}),
        ),
        (
            "setChatMenuButton",
            json!({"menu_button":{"type":"commands"}}),
        ),
        (
            "setWebhook",
            json!({"url":format!("{}telegram/webhook",web.as_str()),"allowed_updates":["message","callback_query"]}),
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_read_in_utc() {
        assert_eq!(date(0).unwrap(), "01 Jan 1970, 00:00 UTC");
        assert_eq!(date(1_800_000_000).unwrap(), "15 Jan 2027, 08:00 UTC");
        assert_eq!(date(1_709_251_199).unwrap(), "29 Feb 2024, 23:59 UTC");
        assert!(date(u64::MAX).is_none());
    }

    #[test]
    fn local_buttons_become_paths() {
        let web = Url::parse("http://localhost:3000").unwrap();
        let data = json!({"items":[{"id":"delivery-1","telegramUser":"7","kind":"operation","text":"A < B","createdAt":1800000000,"href":"/positions?x=1&y=2"}],"nextCursor":null});
        let page = invictus_telegram::delivery::delivery_page(
            axum::http::StatusCode::OK,
            data.to_string().as_bytes(),
        )
        .unwrap();
        let msg = delivery(&web, &page.items()[0], false);
        assert!(msg.get("reply_markup").is_none());
        assert!(
            msg["text"]
                .as_str()
                .unwrap()
                .contains("/positions?x=1&amp;y=2")
        );
        assert!(
            !home(
                &web,
                StatusReport::Counts {
                    unread_alerts: 0,
                    active_rules: 1
                },
                false
            )
            .to_string()
            .contains("http")
        );
    }
    proptest::proptest! {
        #[test]
        fn escape_roundtrips_as_text(input in "(.|\\n)*"){
            let html=escape(&input);
            let raw=html.replace("&lt;","").replace("&gt;","").replace("&quot;","").replace("&amp;","");
            assert!(!raw.contains(['&','<','>','"']));
            assert_eq!(html.replace("&lt;","<").replace("&gt;",">").replace("&quot;","\"").replace("&amp;","&"),input);
        }
    }
}
