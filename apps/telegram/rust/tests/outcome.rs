#![cfg(feature = "webhook-admission")]

use axum::http::StatusCode;
use invictus_telegram::outcome::{LinkReport, StatusReport, link_report, status_report};

#[test]
fn recognizes_only_the_three_incumbent_link_statuses() {
    for (status, expected) in [
        (204, LinkReport::ReportedLinked),
        (404, LinkReport::Invalid),
        (409, LinkReport::Taken),
        (200, LinkReport::Unavailable),
        (201, LinkReport::Unavailable),
        (302, LinkReport::Unavailable),
        (401, LinkReport::Unavailable),
        (503, LinkReport::Unavailable),
    ] {
        assert_eq!(link_report(StatusCode::from_u16(status).unwrap()), expected);
    }
}

#[test]
fn reads_exact_safe_counts_only_from_200() {
    let body = br#"{"unreadAlerts":9007199254740991.0,"activeRules":0}"#;
    assert_eq!(
        status_report(StatusCode::OK, body),
        StatusReport::Counts {
            unread_alerts: 9_007_199_254_740_991,
            active_rules: 0
        }
    );
    assert_eq!(
        status_report(StatusCode::NOT_FOUND, b"non-JSON"),
        StatusReport::Unlinked
    );
    for status in [204, 301, 401, 403, 409, 429, 500, 503] {
        assert_eq!(
            status_report(StatusCode::from_u16(status).unwrap(), body),
            StatusReport::Unavailable
        );
    }
}

#[test]
fn invalid_or_oversized_bodies_do_not_become_empty_accounts() {
    for body in [
        r#"{"unreadAlerts":0,"activeRules":0,"scope":"another account"}"#,
        r#"{"unreadAlerts":0,"activeRules":"0"}"#,
        r#"{"unreadAlerts":0}"#,
        r#"{"unreadAlerts":null,"activeRules":0}"#,
        r#"{"unreadAlerts":0,"activeRules":-1}"#,
        r#"{"unreadAlerts":0,"activeRules":0.1}"#,
        r#"{"unreadAlerts":9007199254740992,"activeRules":0}"#,
        r#"{"unreadAlerts":0,"activeRules":1e999}"#,
        r#""#,
    ] {
        assert_eq!(
            status_report(StatusCode::OK, body.as_bytes()),
            StatusReport::Unavailable
        );
    }
    let mut body = br#"{"unreadAlerts":0,"activeRules":0}"#.to_vec();
    body.resize(4096, b' ');
    assert_eq!(
        status_report(StatusCode::OK, &body),
        StatusReport::Counts {
            unread_alerts: 0,
            active_rules: 0
        }
    );
    body.push(b' ');
    assert_eq!(
        status_report(StatusCode::OK, &body),
        StatusReport::Unavailable
    );
}

#[test]
fn ambiguous_or_positional_counts_never_become_exact() {
    for body in [
        r#"{"unreadAlerts":9,"activeRules":0,"unreadAlerts":0}"#,
        r#"{"unreadAlerts":0,"activeRules":9,"activeRules":0}"#,
        r#"{"unreadAlerts":9,"activeRules":0,"\u0075nreadAlerts":0}"#,
        r#"{"unreadAlerts":0,"activeRules":0,"activeRules":0}"#,
        r#"[0,0]"#,
    ] {
        assert_eq!(
            status_report(StatusCode::OK, body.as_bytes()),
            StatusReport::Unavailable,
            "{body}"
        );
    }
    assert_eq!(
        status_report(
            StatusCode::OK,
            b"\r\n {\n\"activeRules\":0,\"unreadAlerts\":1}\t"
        ),
        StatusReport::Counts {
            unread_alerts: 1,
            active_rules: 0
        }
    );
}
