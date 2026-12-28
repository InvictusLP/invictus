use super::*;
use std::{
    future::ready,
    net::Ipv6Addr,
    sync::atomic::{AtomicUsize, Ordering},
};

const HOST: &str = "auth.fixture.invalid";
const ACTION: &str = "fixture_login";
const TS: &str = "2026-01-01T00:00:00Z";

fn response(body: impl AsRef<[u8]>) -> ConfirmedSiteverifyResponse {
    // Synthetic decoder specimens, never expose an AcceptedChallenge.
    ConfirmedSiteverifyResponse {
        url: SITEVERIFY_URL.into(),
        redirects: 0,
        status: 200,
        content_types: vec!["application/json".into()],
        body: body.as_ref().to_vec(),
    }
}

fn success(host: &str, action: &str, ts: &str) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "success": true, "hostname": host, "action": action, "challenge_ts": ts,
        "error-codes": [], "cdata": "ignored", "metadata": { "ephemeral_id": "ignored" },
    }))
    .unwrap()
}

fn at(seconds: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_767_225_600 + seconds)
}

fn decode_example(body: impl AsRef<[u8]>) -> Result<Duration, SiteverifyRefusal> {
    decode(&response(body), HOST, ACTION, at(1))
}

#[test]
fn exact_vendor_success_fields_and_clock_boundaries() {
    let good = response(success(HOST, ACTION, TS));
    assert_eq!(
        decode(&good, HOST, ACTION, at(0)),
        Ok(Duration::from_secs(300))
    );
    assert_eq!(
        decode(&good, HOST, ACTION, at(299)),
        Ok(Duration::from_secs(1))
    );
    assert_eq!(
        decode(&good, HOST, ACTION, at(300)),
        Err(SiteverifyRefusal::ExpiredOrDuplicate)
    );
    assert_eq!(
        decode(&good, HOST, ACTION, at(301)),
        Err(SiteverifyRefusal::ExpiredOrDuplicate)
    );
    let early = at(0) - Duration::from_millis(1);
    assert_eq!(
        decode(&good, HOST, ACTION, early),
        Err(SiteverifyRefusal::ChallengeFailed)
    );
    let ms = at(300) - Duration::from_millis(1);
    assert_eq!(
        decode(&good, HOST, ACTION, ms),
        Ok(Duration::from_millis(1))
    );
    let precise = response(success(HOST, ACTION, "2026-01-01T01:00:00.005+01:00"));
    assert_eq!(
        decode(&precise, HOST, ACTION, at(1)),
        Ok(Duration::from_millis(299_005))
    );
    assert_eq!(
        decode_example(success(HOST, ACTION, "2026-02-31T00:00:00Z")),
        Err(SiteverifyRefusal::Unavailable)
    );
}

#[test]
fn same_configured_action_and_full_hostname_only() {
    assert!(valid_hostname(HOST) && valid_action(ACTION));
    for bad in [
        "https://auth.fixture.invalid",
        "*.fixture.invalid",
        "127.0.0.1",
        "auth..invalid",
        "auth.fixture.invalid.",
        "AUTH.fixture.invalid",
        "auth.fixture.invalid:443",
    ] {
        assert!(!valid_hostname(bad));
    }
    for bad in [
        "",
        "sign in",
        "signin!",
        "abcdefghijklmnopqrstuvwxyz0123456",
    ] {
        assert!(!valid_action(bad));
    }
    for (host, action) in [
        (HOST, ""),
        (HOST, "fixture-other"),
        ("x.auth.fixture.invalid", ACTION),
        ("AUTH.fixture.invalid", ACTION),
        ("auth.fixture.invalid.", ACTION),
    ] {
        assert_eq!(
            decode_example(success(host, action, TS)),
            Err(SiteverifyRefusal::ChallengeFailed)
        );
    }
    assert_eq!(decode_example(br#"{"success":true,"hostname":"auth.fixture.invalid","challenge_ts":"2026-01-01T00:00:00Z"}"#),
        Err(SiteverifyRefusal::ChallengeFailed));
}

#[test]
fn only_a_single_direct_successful_json_response_is_admitted_by_decoder() {
    let body = success(HOST, ACTION, TS);
    let mut response = response(body);
    for code in [201, 204, 301, 307, 429, 503] {
        response.status = code;
        assert_eq!(
            decode(&response, HOST, ACTION, at(1)),
            Err(SiteverifyRefusal::Unavailable)
        );
    }
    response.status = 200;
    response.redirects = 1;
    assert_eq!(
        decode(&response, HOST, ACTION, at(1)),
        Err(SiteverifyRefusal::Unavailable)
    );
    response.redirects = 0;
    for url in [
        "http://challenges.cloudflare.com/turnstile/v0/siteverify",
        "https://other.invalid/",
        "https://challenges.cloudflare.com/turnstile/v0/siteverify?x=1",
    ] {
        response.url = url.into();
        assert_eq!(
            decode(&response, HOST, ACTION, at(1)),
            Err(SiteverifyRefusal::Unavailable)
        );
    }
    response.url = SITEVERIFY_URL.into();
    for media in [
        vec![],
        vec!["application/json", "application/json"],
        vec!["text/html"],
        vec!["application/json, application/json"],
        vec!["application/json; charset=latin1"],
        vec!["application/json; charset=utf-8; charset=utf-8"],
    ] {
        response.content_types = media.into_iter().map(str::to_owned).collect();
        assert_eq!(
            decode(&response, HOST, ACTION, at(1)),
            Err(SiteverifyRefusal::Unavailable)
        );
    }
    response.content_types = vec!["Application/JSON; charset=\"UTF-8\"".into()];
    assert_eq!(
        decode(&response, HOST, ACTION, at(1)),
        Ok(Duration::from_secs(299))
    );
    response.body.resize(MAX_RESPONSE_BYTES + 1, b' ');
    assert_eq!(
        decode(&response, HOST, ACTION, at(1)),
        Err(SiteverifyRefusal::Unavailable)
    );
}

#[test]
fn duplicate_fields_conflicts_provider_replay_and_errors_are_not_success() {
    let duplicate = [
        br#"{"success":true,"success":false}"#.as_slice(),
        br#"{"success":false,"action":null,"action":"fixture_login"}"#,
        br#"{"success":false,"hostname":"a.invalid","hostname":"b.invalid"}"#,
        br#"{"success":false,"error-codes":[],"error-codes":[]}"#,
        br#"{"success":false,"challenge_ts":null,"challenge_ts":"2026-01-01T00:00:00Z"}"#,
        br#"{"success":false,"error-codes":["invalid-input-response","invalid-input-response"]}"#,
        br#"{"success":"true"}"#,
        br#"{"action":"fixture_login"}"#,
        br#"{"success":true,"error-codes":["invalid-input-response"]}"#,
        br#"{"success":false,"error-codes":["invalid-input-secret"]}"#,
        br#"{"success":false,"error-codes":["internal-error"]}"#,
        br#"{"success":true,"unexpected":true}"#,
    ];
    for body in duplicate {
        assert_eq!(decode_example(body), Err(SiteverifyRefusal::Unavailable));
    }
    assert_eq!(
        decode_example(br#"{"success":false,"error-codes":["timeout-or-duplicate"]}"#),
        Err(SiteverifyRefusal::ExpiredOrDuplicate)
    );
    assert_eq!(
        decode_example(br#"{"success":false,"error-codes":["invalid-input-response"]}"#),
        Err(SiteverifyRefusal::ChallengeFailed)
    );
}

#[test]
fn incumbent_form_has_only_fixed_fields_correct_encoding_and_no_retry_key() {
    assert_eq!(SiteverifyRequest::URL, SITEVERIFY_URL);
    assert_eq!(SiteverifyRequest::METHOD, "POST");
    assert_eq!(
        SiteverifyRequest::CONTENT_TYPE,
        "application/x-www-form-urlencoded"
    );
    let ip = IpAddr::V6(Ipv6Addr::LOCALHOST);
    let body = form("fixture-s&+", "local-t+&/%", ip).ok().unwrap();
    assert!(body.body() == b"secret=fixture-s%26%2B&response=local-t%2B%26%2F%25&remoteip=%3A%3A1");
    for token in ["", "a b", "é"] {
        assert!(matches!(
            form("fixture", token, ip),
            Err(SiteverifyRefusal::ChallengeFailed)
        ));
    }
    assert!(matches!(
        form("fixture", &"x".repeat(MAX_TOKEN + 1), ip),
        Err(SiteverifyRefusal::ChallengeFailed)
    ));
}

struct RefusingEgress(AtomicUsize);
impl sealed::Egress for RefusingEgress {}
impl AuditedSiteverifyHttps for RefusingEgress {
    fn send(
        &self,
        _: SiteverifyRequest,
        _: Instant,
    ) -> impl Future<Output = Result<ConfirmedSiteverifyResponse, SiteverifyRefusal>> + Send {
        self.0.fetch_add(1, Ordering::SeqCst);
        ready(Err(SiteverifyRefusal::Unavailable))
    }
}

struct RecordedFence(AtomicUsize);
impl sealed::Replay for RecordedFence {}
impl SharedSiteverifyReplayFence for RecordedFence {
    fn reserve_once(
        &self,
        digest: ReplayDigest,
        retain_for: Duration,
        deadline: Instant,
    ) -> impl Future<Output = Result<Reservation, SiteverifyRefusal>> + Send {
        assert!(digest.as_bytes() == replay_digest(&[7; 32], "synthetic").as_bytes());
        assert_eq!(retain_for, Duration::from_secs(305));
        assert!(deadline > Instant::now());
        let first = self.0.fetch_add(1, Ordering::SeqCst) == 0;
        ready(Ok(if first {
            Reservation::Acquired
        } else {
            Reservation::Duplicate
        }))
    }
}

#[tokio::test]
async fn blocked_send_stays_refused_and_repeat_never_reaches_egress() {
    let adapter = SiteverifyAdapter {
        egress: RefusingEgress(AtomicUsize::new(0)),
        replay: RecordedFence(AtomicUsize::new(0)),
        widget: Widget {
            hostname: HOST.into(),
            action: ACTION.into(),
            secret: Zeroizing::new("fixture-only".into()),
            replay_cohort: [7; 32],
        },
    };
    let peer = ConfirmedPeer(IpAddr::V6(Ipv6Addr::LOCALHOST));
    assert!(matches!(
        adapter.verify("bad token", &peer).await,
        Err(SiteverifyRefusal::ChallengeFailed)
    ));
    assert_eq!(adapter.replay.0.load(Ordering::SeqCst), 0);
    assert!(matches!(
        adapter.verify("synthetic", &peer).await,
        Err(SiteverifyRefusal::Unavailable)
    ));
    assert!(matches!(
        adapter.verify("synthetic", &peer).await,
        Err(SiteverifyRefusal::ExpiredOrDuplicate)
    ));
    assert_eq!(adapter.egress.0.load(Ordering::SeqCst), 1);
    assert_eq!(adapter.replay.0.load(Ordering::SeqCst), 2);
    assert_ne!(
        replay_digest(&[7; 32], "synthetic").as_bytes(),
        replay_digest(&[8; 32], "synthetic").as_bytes()
    );
}
