//! All user-visible text. Only trusted markup is interpolated unescaped.
use crate::env::public;
use invictus_telegram::command::Page;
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
    if invictus_telegram::admission::Action::parse(data).is_none() {
        return json!({"text":"Home","callback_data":"v1:home"});
    }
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
        "<b>How to use INVICTUS</b>\nGet a link code in Account on the web and send it here.\nUse /menu to see your positions, results and wallets. Choose Alerts to read notifications or mute a rule.\nThe bot never holds or asks for your private key.",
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
    let mut rows = vec![
        vec![
            primary(callback("Positions", "v1:positions")),
            callback("Result", "v1:result"),
        ],
        vec![
            callback(&format!("Alerts · {count}"), "v1:alerts"),
            callback("Wallet", "v1:wallet"),
            callback("Settings", "v1:settings"),
        ],
        vec![callback("Refresh", "v1:home"), callback("Help", "v1:help")],
    ];
    if public(web) {
        rows.push(vec![link(web, "Open INVICTUS", "/")])
    } else {
        text.push_str("\nINVICTUS: /")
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
            body["reply_markup"] = json!({"inline_keyboard":[[primary(link(web,if path.starts_with("/positions"){"Open position"}else{"View in INVICTUS"},path))]]});
        } else if public(web) {
            suffix = format!("\n{}{path}", web.origin().ascii_serialization())
        } else {
            suffix = format!("\n{path}")
        }
    }
    if item.digest == Some(true) {
        body["disable_notification"] = json!(true)
    }
    if !plain {
        let mut buttons = Vec::new();
        for (label, verb, id) in [
            ("Mute this rule", "rule", &item.rule_id),
            ("Mark read", "read", &item.notification_id),
        ] {
            if let Some(id) = id {
                let data = format!("v1:{verb}:{id}");
                if data.len() <= 64 {
                    buttons.push(callback(label, &data));
                }
            }
        }
        if !buttons.is_empty() {
            if body.get("reply_markup").is_none() {
                body["reply_markup"] = json!({"inline_keyboard":[]})
            }
            if let Some(rows) = body["reply_markup"]["inline_keyboard"].as_array_mut() {
                rows.push(json!(buttons))
            }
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
                {"command":"positions","description":"Check your positions"},
                {"command":"alerts","description":"Read alerts and manage rules"},
                {"command":"result","description":"Check your seven-day result"},
                {"command":"wallet","description":"View wallets"},
                {"command":"settings","description":"Review delivery settings"},
                {"command":"sessions","description":"Review sessions"},
                {"command":"web","description":"Open INVICTUS"},
                {"command":"help","description":"Get help with your account"}
            ]}),
        ),
        (
            "setMyDescription",
            json!({"description":"Check your positions, review results and manage alerts. Open Account in INVICTUS to link this chat."}),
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

fn back() -> Vec<Value> {
    vec![callback("Home", "v1:home")]
}
pub fn web(web: &Url) -> Value {
    account(
        web,
        "<b>INVICTUS</b>\nReview changes and manage your account on the web.",
        "Open INVICTUS",
    )
}
pub fn confirm() -> Value {
    let mut remove = callback("Unlink this chat", "v1:unlink");
    remove["style"] = json!("danger");
    screen(
        "<b>Unlink this chat?</b>\nYou’ll stop receiving alerts here. Your rules and inbox will stay in your account.",
        vec![vec![remove], vec![callback("Cancel", "v1:settings")]],
    )
}
pub fn disconnected(web: &Url) -> Value {
    account(
        web,
        "<b>This chat is unlinked</b>\nGet a new code in Account to reconnect.",
        "Open account",
    )
}
pub fn retry() -> Value {
    screen(
        "Your account is unavailable. Try again in a moment.",
        vec![vec![callback("Retry", "v1:home")]],
    )
}
pub fn changed() -> Value {
    screen(
        "This rule has changed. Review it before you try again.",
        vec![vec![callback("Review rules", "v1:rules")], back()],
    )
}
pub fn read(data: &Value) -> Option<Value> {
    let unread = data["unread"].as_u64()?;
    Some(screen(
        &format!("<b>Marked as read</b>\nUnread alerts · {unread}"),
        vec![vec![callback("Alerts", "v1:alerts")], back()],
    ))
}
fn label(value: &Value) -> Option<String> {
    Some(escape(value.as_str().filter(|s| s.chars().count() <= 256)?))
}
fn usd(v: &Value) -> String {
    let status = v["status"].as_str();
    if status == Some("disputed") {
        return "disputed".into();
    }
    let Some(value) = v["value"].as_str().filter(|s| s.len() <= 128) else {
        return "unavailable".into();
    };
    let amount = escape(value);
    match status {
        Some("exact") => format!("${amount}"),
        Some("stale") => format!("${amount} (stale)"),
        Some("provisional") => format!("${amount} (provisional)"),
        _ => "unavailable".into(),
    }
}
// Round to the nearest of ten intervals. If scaled integers cannot fit, show the prices alone.
fn bar(position: &Value) -> Option<String> {
    let mut prices = Vec::new();
    let mut scale = 0;
    for name in ["rangeLow", "price", "rangeHigh"] {
        let price = &position[name];
        if price["status"] != "exact" {
            return None;
        }
        let text = price["value"].as_str()?;
        let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
        let places = u32::try_from(fraction.len()).ok()?;
        scale = scale.max(places);
        prices.push((format!("{whole}{fraction}").parse::<u128>().ok()?, places));
    }
    let scaled = |i: usize| {
        prices[i]
            .0
            .checked_mul(10u128.checked_pow(scale - prices[i].1)?)
    };
    let (lo, now, hi) = (scaled(0)?, scaled(1)?, scaled(2)?);
    let width = hi.checked_sub(lo)?;
    if now < lo {
        return Some("● ├──────────┤".into());
    }
    if now > hi {
        return Some("├──────────┤ ●".into());
    }
    let index = (now - lo)
        .checked_mul(10)?
        .checked_add(width / 2)?
        .checked_div(width)?;
    let mark = usize::try_from(index).ok()?.min(10);
    Some(format!("├{}●{}┤", "─".repeat(mark), "─".repeat(10 - mark)))
}
fn position(p: &Value) -> Option<String> {
    let pool = &p["pool"];
    let range = match p["state"].as_str()? {
        "out-of-range" => "out of range",
        "near-edge" => "near the edge",
        "in-range" => "in range",
        _ => return None,
    };
    let mut text = format!(
        "<b>{} / {}</b> · {range}\n{}\n\n",
        label(&pool["base"]["symbol"])?,
        label(&pool["quote"]["symbol"])?,
        label(&pool["identity"]["chain"])?
    );
    if p.get("rangeLow")?.is_null() && p.get("rangeHigh")?.is_null() {
        text.push_str("Full range\n")
    } else {
        let marker = bar(p).unwrap_or_else(|| "to".into());
        text.push_str(&format!(
            "<code>{} {marker} {}</code>\n",
            usd(&p["rangeLow"]),
            usd(&p["rangeHigh"])
        ));
    }
    text.push_str(&format!(
        "Price now  {}\nValue  {}\nUnclaimed fees  {}",
        usd(&p["price"]),
        usd(&p["valueUsd"]),
        usd(&p["unclaimedUsd"])
    ));
    Some(text)
}
fn preferences(rule: &Value) -> Option<String> {
    let delivery = &rule["delivery"];
    let quiet = match delivery.get("quietHours")? {
        Value::Null => "off".into(),
        hours => format!(
            "{}–{} {}",
            label(&hours["from"])?,
            label(&hours["to"])?,
            label(&hours["timeZone"])?
        ),
    };
    Some(format!(
        "Quiet hours  {quiet}\nDigest  {}",
        label(&delivery["digest"])?
    ))
}
fn rule_title(rule: &Value) -> Option<String> {
    let kind = label(&rule["kind"])?.replace('-', " ");
    let subject = rule["subject"]["id"]
        .as_str()
        .map(|s| format!(" · {}", escape(s)))
        .unwrap_or_default();
    Some(format!("{kind}{subject}"))
}
pub fn rule(data: &Value) -> Option<Value> {
    let id = data["id"].as_str()?;
    let revision = data["revision"].as_u64()?;
    let toggle = if data["enabled"].as_bool()? {
        ("Disable", "off")
    } else {
        ("Enable", "on")
    };
    let action = |text: &str, verb: &str| callback(text, &format!("v1:{verb}:{id}:{revision}"));
    let mute = match data.get("mutedUntil")? {
        Value::Null => "Mute is off".into(),
        value => format!("Mute ends {}", date(value.as_u64()?)?),
    };
    let text = format!(
        "<b>{}</b>\n{mute}\n{}",
        rule_title(data)?,
        preferences(data)?
    );
    Some(screen(
        &text,
        vec![
            vec![
                action("Mute 1 h", "1h"),
                action("8 h", "8h"),
                action("24 h", "24h"),
            ],
            vec![action("Unmute", "unmute"), action(toggle.0, toggle.1)],
            vec![callback("Rules", "v1:rules"), callback("Home", "v1:home")],
        ],
    ))
}

pub fn page(web: &Url, page: Page, cursor: &str, data: &Value) -> Option<Value> {
    let mut rows = Vec::new();
    let mut text = String::new();
    let mut path = None;
    let mut more = data["nextCursor"].as_str().map(str::to_owned);
    let key = match page {
        Page::Positions => {
            match data["positions"].as_array()?.first() {
                Some(p) => {
                    text = position(p)?;
                    let mut url = web.join("/positions").ok()?;
                    url.query_pairs_mut().append_pair("id", p["id"].as_str()?);
                    path = Some(("Open position", url[url::Position::BeforePath..].to_owned()));
                }
                None => text.push_str("<b>Positions</b>\nYou have no open positions."),
            }
            "positions"
        }
        Page::Result => {
            text = format!(
                "<b>Your result</b> · {}\n\nRealized  {}\nAll time realized  {}\nActive liquidity  {}\nUnclaimed fees  {}\nTotal profit or loss  {}",
                label(&data["period"])?,
                usd(&data["realizedUsd"]),
                usd(&data["realizedAllTimeUsd"]),
                usd(&data["activeLiquidityUsd"]),
                usd(&data["unclaimedFeesUsd"]),
                usd(&data["totalPnlUsd"])
            );
            "result"
        }
        Page::Wallet => {
            let wallets = data["wallets"].as_array()?;
            let at = if cursor.is_empty() {
                0
            } else {
                cursor.parse::<usize>().ok()?
            };
            if wallets.is_empty() {
                text.push_str("<b>Wallets</b>\nYou have no wallets.")
            } else {
                let wallet = wallets.get(at)?;
                let address = wallet["address"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 256)?;
                text = format!(
                    "<b>Wallet</b> · {}\n<code>{}</code>\n\nValue  {}\nAll wallets  {}",
                    label(&wallet["name"])?,
                    escape(address),
                    usd(&wallet["valueUsd"]),
                    usd(&data["totalUsd"])
                );
                rows.push(vec![primary(
                    json!({"text":"Copy address","copy_text":{"text":address}}),
                )]);
                more = (at + 1 < wallets.len()).then(|| (at + 1).to_string())
            }
            "wallet"
        }
        Page::Sessions => {
            text.push_str("<b>Sessions</b>");
            let sessions = data["sessions"].as_array()?;
            if sessions.is_empty() {
                text.push_str("\nNo active sessions.")
            }
            for s in sessions.iter().take(5) {
                let device = label(&s["device"])?;
                text.push_str(&format!(
                    "\n\n{}\nLast active {}",
                    if device.is_empty() {
                        "Device unavailable"
                    } else {
                        &device
                    },
                    date(s["lastSeenAt"].as_u64()?)?
                ));
            }
            "sessions"
        }
        Page::Alerts => {
            let unread = data["unread"].as_u64()?;
            text = format!("<b>Alerts</b> · {unread} unread");
            let items = data["items"].as_array()?;
            if items.is_empty() {
                text.push_str("\nNo alerts yet.")
            }
            for item in items.iter().take(5) {
                let title = label(&item["title"])?;
                let title = if item["read"].as_bool()? {
                    title
                } else {
                    format!("<b>{title}</b>")
                };
                text.push_str(&format!("\n\n{title}\n{}", date(item["at"].as_u64()?)?));
            }
            if unread > 0 {
                rows.push(vec![primary(callback("Mark all read", "v1:read"))])
            }
            rows.push(vec![callback("Manage rules", "v1:rules")]);
            "alerts"
        }
        Page::Rules | Page::Settings => {
            let settings = page == Page::Settings;
            text.push_str(if settings {
                "<b>Settings</b>"
            } else {
                "<b>Alert rules</b>\nChoose a rule to change it."
            });
            let rules = data["rules"].as_array()?;
            if rules.is_empty() {
                text.push_str("\nYou have no alert rules.")
            }
            for (i, r) in rules.iter().take(5).enumerate() {
                let title = rule_title(r)?;
                let state = if r["enabled"].as_bool()? { "on" } else { "off" };
                text.push_str(&format!("\n\n{}. {title} · {state}", i + 1));
                if settings {
                    text.push_str(&format!("\n{}", preferences(r)?));
                } else {
                    rows.push(vec![callback(
                        &format!("Rule {}", i + 1),
                        &format!("v1:rule:{}", r["id"].as_str()?),
                    )]);
                }
            }
            if settings {
                path = Some(("Change on the web", "/alerts".into()));
                rows.push(vec![
                    callback("Sessions", "v1:sessions"),
                    callback("Unlink", "v1:disconnect"),
                ]);
                "settings"
            } else {
                "rules"
            }
        }
        Page::Web => return Some(self::web(web)),
    };
    if let Some((label, path)) = path {
        if public(web) {
            rows.insert(0, vec![primary(link(web, label, &path))])
        } else {
            text.push_str(&format!("\n{}", escape(&path)))
        }
    }
    let mut nav = Vec::new();
    if !cursor.is_empty() {
        nav.push(callback("First", &format!("v1:{key}")))
    }
    if let Some(next) = more {
        nav.push(callback("Next", &format!("v1:{key}:{next}")))
    }
    if !nav.is_empty() {
        rows.push(nav)
    }
    rows.push(back());
    let mut body = screen(&text, rows);
    if page == Page::Wallet {
        body["protect_content"] = json!(true)
    }
    Some(body)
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
    #[test]
    fn silent_only_for_a_digest_and_no_callback_authority() {
        let web = Url::parse("https://app.example.org").unwrap();
        for digest in [true, false] {
            let page = json!({"items":[{"id":"delivery-1","telegramUser":"7","kind":"alert","text":"Daily digest","createdAt":1800000000,"href":"/positions","digest":digest,"notificationId":"notice-001","ruleId":"rule-001","alertKind":"price-move"}],"nextCursor":null});
            let parsed = invictus_telegram::delivery::delivery_page(
                axum::http::StatusCode::OK,
                page.to_string().as_bytes(),
            )
            .unwrap();
            let sent = delivery(&web, &parsed.items()[0], false);
            assert_eq!(sent.get("disable_notification").is_some(), digest);
            assert_eq!(
                sent["reply_markup"]["inline_keyboard"][1],
                json!([{"text":"Mute this rule","callback_data":"v1:rule:rule-001"},{"text":"Mark read","callback_data":"v1:read:notice-001"}])
            );
        }
    }
    proptest::proptest! {
        #[test]
        fn marker_is_the_nearest_interval(low in 0u64..1000000,width in 1u64..1000000,offset in 0u64..1000000){
            let exact=|n:u64|json!({"status":"exact","value":n.to_string()});
            let position=json!({"rangeLow":exact(low),"rangeHigh":exact(low+width),"price":exact(low+offset)});
            let result=bar(&position).unwrap();
            if offset>width {assert!(result.ends_with('●'))}
            else{
                let expected=(0..=10).rev().min_by_key(|i| (i*width).abs_diff(10*offset)).unwrap();
                assert_eq!(result.chars().position(|c|c=='●'),Some(expected as usize+1))
            }
        }
        #[test]
        fn escape_roundtrips_as_text(input in "(.|\\n)*"){
            let html=escape(&input);
            let raw=html.replace("&lt;","").replace("&gt;","").replace("&quot;","").replace("&amp;","");
            assert!(!raw.contains(['&','<','>','"']));
            assert_eq!(html.replace("&lt;","<").replace("&gt;",">").replace("&quot;","\"").replace("&amp;","&"),input);
        }
    }
}
