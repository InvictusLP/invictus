//! The stored review of an operation: what the user confirms once. It is read whole and held to the contract, so a
//! review that lost a check, an amount or its hash is refused and never shown as one that can be confirmed.
use serde::{Deserialize, Deserializer, Serialize, de::Error};

use super::document::{
    CallData, Chain, Decimal, Digest, EvmAddress, Figure, List, Message, PublicId, Text, Token,
    Units, Whole, nullable, present,
};

/// The most transactions one operation has.
pub(super) const STEP_LIMIT: usize = 16;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Step {
    Approve,
    Wrap,
    Swap,
    Mint,
    Withdraw,
    Collect,
    Order,
    Fee,
    Transfer,
    Revoke,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Signer {
    Embedded,
    Linked,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Via {
    Direct,
    Permit2,
    SplDelegate,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Busy {
    operation_id: PublicId,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "format",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
enum Payload {
    EvmCall {
        to: EvmAddress,
        data: CallData,
        value: Units,
        #[serde(
            default,
            deserialize_with = "present",
            skip_serializing_if = "Option::is_none"
        )]
        max_network_fee: Option<Units>,
    },
    SolanaMessage {
        message: Message,
    },
}

#[derive(Debug, Serialize, Deserialize)]
struct Call {
    label: Text<0, 120>,
    #[serde(deserialize_with = "nullable")]
    token: Option<Token>,
    #[serde(deserialize_with = "nullable")]
    units: Option<Units>,
    #[serde(deserialize_with = "nullable")]
    to: Option<Text<0, 64>>,
}

/// An amount without its token has no decimals to read it at.
fn calls<'de, D: Deserializer<'de>>(from: D) -> Result<List<Call, 0, 12>, D::Error> {
    let calls = List::<Call, 0, 12>::deserialize(from)?;
    if calls
        .0
        .iter()
        .any(|call| call.units.is_some() && call.token.is_none())
    {
        return Err(D::Error::custom("an amount without its token"));
    }
    Ok(calls)
}

fn index<'de, D: Deserializer<'de>>(from: D) -> Result<u8, D::Error> {
    u8::deserialize(from).and_then(|index| {
        (usize::from(index) < STEP_LIMIT)
            .then_some(index)
            .ok_or_else(|| D::Error::custom("no such step"))
    })
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transaction {
    #[serde(deserialize_with = "index")]
    index: u8,
    step: Step,
    chain: Chain,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    signing_payload: Option<Payload>,
    #[serde(deserialize_with = "calls")]
    decoded: List<Call, 0, 12>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Amount {
    token: Token,
    units: Units,
    value_usd: Figure,
}

#[derive(Debug, Serialize, Deserialize)]
struct Approval {
    token: Token,
    spender: Text<0, 64>,
    units: Units,
    via: Via,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bounds {
    slippage_percent: Decimal,
    price_impact_percent: Figure,
    max_loss_percent: Decimal,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fees {
    network_usd: Figure,
    platform_fee_usd: Figure,
    swap_fee_usd: Figure,
    rent_usd: Figure,
    tip_usd: Figure,
    discount_usd: Figure,
}

#[derive(Debug, Serialize, Deserialize)]
struct Block {
    code: Text<0, 64>,
    reason: Text<0, 200>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Acknowledgement {
    id: Text<0, 64>,
    text: Text<0, 300>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    hash: Digest,
    built_at: Whole,
    expires_at: Whole,
    signer: Signer,
    private: bool,
    step_up_required: bool,
    mfa_required: bool,
    #[serde(deserialize_with = "nullable")]
    wallet_busy: Option<Busy>,
    transactions: List<Transaction, 1, STEP_LIMIT>,
    pays: List<Amount, 0, 4>,
    receives: List<Amount, 0, 4>,
    minimum: List<Amount, 0, 4>,
    approvals: List<Approval, 0, 8>,
    bounds: Bounds,
    fees: Fees,
    blocks: List<Block, 0, 8>,
    acknowledgements: List<Acknowledgement, 0, 8>,
    warnings: List<Text<0, 200>, 0, 8>,
    #[serde(deserialize_with = "nullable")]
    dust_note: Option<Text<0, 200>>,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn whole() -> Value {
        let token = json!({"chain": "base", "address": null, "symbol": "ETH", "name": "Ether", "logo": null, "decimals": 18});
        let none = json!({"status": "unavailable", "reason": "none"});
        json!({
            "hash": "ab".repeat(32), "builtAt": 1, "expiresAt": 2, "signer": "embedded", "private": true,
            "stepUpRequired": false, "mfaRequired": false, "walletBusy": null,
            "transactions": [{
                "index": 0, "step": "swap", "chain": "base",
                "signingPayload": {"format": "evm-call", "to": format!("0x{}", "Ab".repeat(20)), "data": "0x01",
                    "value": "0", "maxNetworkFee": "9"},
                "decoded": [{"label": "Swap", "token": token, "units": "5", "to": null}],
            }],
            "pays": [{"token": token, "units": "5", "valueUsd": none}], "receives": [], "minimum": [],
            "approvals": [{"token": token, "spender": "0x1", "units": "5", "via": "spl-delegate"}],
            "bounds": {"slippagePercent": "0.5", "priceImpactPercent": none, "maxLossPercent": "1"},
            "fees": {"networkUsd": none, "platformFeeUsd": none, "swapFeeUsd": none, "rentUsd": none, "tipUsd": none,
                "discountUsd": none},
            "blocks": [], "acknowledgements": [], "warnings": [], "dustNote": null,
        })
    }

    #[test]
    fn a_whole_review_is_given_back_as_stored_without_what_the_contract_does_not_name() {
        let mut stored = whole();
        stored["internal"] = json!("not for the wire");
        let review: Review = serde_json::from_value(stored).unwrap();
        assert_eq!(serde_json::to_value(review).unwrap(), whole());
    }

    #[test]
    fn a_review_that_lost_a_part_is_refused() {
        for name in whole().as_object().unwrap().keys() {
            let mut stored = whole();
            stored.as_object_mut().unwrap().remove(name);
            assert!(serde_json::from_value::<Review>(stored).is_err(), "{name}");
        }
        for (at, value) in [
            ("/hash", json!("AB".repeat(32))),
            ("/transactions", json!([])),
            ("/transactions/0/index", json!(16)),
            ("/transactions/0/step", json!("steal")),
            ("/transactions/0/signingPayload", json!(null)),
            ("/transactions/0/signingPayload/format", json!("raw")),
            ("/transactions/0/signingPayload/value", json!(0)),
            ("/transactions/0/decoded/0/token", json!(null)),
            ("/pays/0/units", json!("-5")),
            ("/fees/tipUsd", json!("0")),
        ] {
            let mut stored = whole();
            *stored.pointer_mut(at).unwrap() = value;
            assert!(serde_json::from_value::<Review>(stored).is_err(), "{at}");
        }
    }
}
