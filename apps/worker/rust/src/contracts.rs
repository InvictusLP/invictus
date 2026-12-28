#[cfg(feature = "retained-outbox")]
use super::{Admitted, MAX_BYTES, Refusal, admit};
#[cfg(not(feature = "retained-outbox"))]
use super::outbox::{Admitted, MAX_BYTES, Refusal, admit};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Oracle {
    label: String,
    topic: String,
    payload: String,
    state: String,
    key: Option<String>,
    reason: Option<String>,
}

#[test]
fn retained_wire_admission_matches_incumbent_schema_and_natural_keys() {
    let rows: Vec<Oracle> =
        serde_json::from_str(include_str!("../tests/fixtures/retained-outbox.json")).unwrap();
    assert_eq!(rows.len(), 32);

    for row in rows {
        let action = admit(&row.topic, Some(&row.payload));
        let (state, key, reason) = match &action {
            Ok(Admitted::Token(key)) => ("enrich", Some(key.as_str()), None),
            Ok(Admitted::PoolNoop(key)) => ("noop", Some(key.as_str()), None),
            Ok(Admitted::Wallet(key)) => ("wallet-backfill", Some(key.as_str()), None),
            Err(why) => ("dead", None, Some(why.code())),
        };
        assert_eq!(state, row.state, "{}", row.label);
        assert_eq!(key, row.key.as_deref(), "{}", row.label);
        assert_eq!(reason, row.reason.as_deref(), "{}", row.label);
    }
}

#[test]
fn admission_fails_closed_above_the_payload_budget_before_decoding() {
    const TOKEN: &str =
        r#"{"type":"token.discovered","v":1,"chain":"eip155:8453","token":"0x1","block":{"number":3}}"#;
    let valid = admit("token.discovered", Some(TOKEN)).unwrap();
    let mut at_budget = String::from(TOKEN);
    at_budget.extend(std::iter::repeat_n(' ', MAX_BYTES - TOKEN.len()));
    assert_eq!(admit("token.discovered", Some(&at_budget)), Ok(valid));
    at_budget.push(' ');
    assert_eq!(
        admit("token.discovered", Some(&at_budget)),
        Err(Refusal::Oversize)
    );
    assert_eq!(admit("token.discovered", None), Err(Refusal::Oversize));
}
