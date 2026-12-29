use super::*;
const ABSENT: &str = "accounts-unknown";
const FOREIGN: &str = "not-the-wallets";
const LOW: &str = "below-minimum-out";
const OUT: &str = "outside-bounds";
const WRONG: &str = "wrong-direction";
pub fn token_account(owner: &str, data: &[u8]) -> Option<V> {
    if !matches!(owner, TOKEN | "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") || data.len() < 165 {
        return None;
    }
    let amount = u64::from_le_bytes(data[64..72].try_into().ok()?);
    Some(object! {mint:key(&data[..32]),owner:key(&data[32..64]),amount:amount.to_string()})
}
pub(crate) fn account(raw: &V) -> Result<V> {
    if raw.is_null() {
        return Ok(V::Null);
    }
    let bytes = hex::decode(text(&raw["data"])?).map_err(|_| BAD)?;
    Ok(token_account(text(&raw["owner"])?, &bytes).unwrap_or(V::Null))
}
pub fn simulation(
    wire: &[u8],
    keys: &[V],
    before: impl FnOnce(&[V]) -> Result<V>,
    after: impl FnOnce(&[u8], &[V], u64) -> Result<V>,
) -> Result<V> {
    let first = before(keys)?;
    let slot = first["slot"].as_u64().ok_or(BAD)?;
    let last = after(wire, keys, slot)?;
    let end = last["slot"].as_u64().ok_or(BAD)?;
    let failed = last["failed"].as_bool().ok_or(BAD)?;
    if end < slot
        || list(&first["accounts"])?.len() != keys.len()
        || (!failed && list(&last["accounts"])?.len() != keys.len())
    {
        return Err(BAD);
    }
    let mut accounts = V::new_object();
    for (i, k) in keys.iter().enumerate() {
        accounts[text(k)?] =
            object! {before:account(&first["accounts"][i])?,after:account(&last["accounts"][i])?};
    }
    Ok(object! {slot:end.to_string(),failed:failed,accounts:accounts})
}
/// On chain only the encoded limits protect the wallet: a swap's or a removal's minimum may not be
/// below the confirmed one, nor an add's maximum above it. A limit the instruction cannot encode refuses.
fn protected(act: Act, intent: &V, bound: &V) -> Result<()> {
    if act == Act::Swap {
        return if natural(&intent["minimumAmountOut"])? < natural(bound)? {
            Err(LOW)
        } else {
            Ok(())
        };
    }
    let add = intent["kind"] == "add";
    for (own, agreed) in (0..2).map(|i| (&intent["bounds"][i], &bound[i])) {
        if own.is_null() {
            return Err(OUT);
        }
        let (own, agreed) = (natural(own)?, natural(agreed)?);
        if (add && own > agreed) || (!add && own < agreed) {
            return Err(OUT);
        }
    }
    Ok(())
}
pub(crate) fn verify(
    act: Act,
    wire: &str,
    intent: &V,
    bound: &V,
    simulate: impl FnOnce(V) -> Result<V>,
) -> Result<V> {
    let swap = act == Act::Swap;
    let add = intent["kind"] == "add";
    let sides = &intent["sides"];
    let keys = if swap {
        if amount(bound)? <= 0.into() {
            return Err(LOW);
        }
        [
            text(&intent["inputAccount"])?,
            text(&intent["outputAccount"])?,
        ]
    } else {
        if list(bound)?.len() != 2
            || bound.members().any(|v| natural(v).is_err())
            || (!add && bound[0] == "0" && bound[1] == "0")
        {
            return Err(OUT);
        }
        [text(&sides[0]["account"])?, text(&sides[1]["account"])?]
    };
    protected(act, intent, bound)?;
    let sim = simulate(object! {wire:wire,accounts:keys.to_vec()}).map_err(|_| BAD)?;
    if sim["failed"].as_bool().ok_or(BAD)? {
        return Err("failed");
    }
    natural(&sim["slot"])?;
    let wallet = text(&intent["wallet"])?;
    let mut moved = vec![];
    let mut mints = vec![];
    for (i, key) in keys.iter().enumerate() {
        let pair = &sim["accounts"][*key];
        let before = &pair["before"];
        let after = &pair["after"];
        let mint = after["mint"].as_str().ok_or(ABSENT)?;
        let fresh =
            swap && pair.has_key("before") && before.is_null() && intent["created"][*key] == mint;
        if (!fresh && !before.is_object())
            || (!swap && (sides[i]["mint"] != mint || before["mint"] != mint))
        {
            return Err(ABSENT);
        }
        if after["owner"] != wallet || (!fresh && before["owner"] != wallet) {
            return Err(FOREIGN);
        }
        if !fresh && before["mint"] != mint {
            return Err(ABSENT);
        }
        mints.push(mint);
        let start = if fresh {
            0.into()
        } else {
            natural(&before["amount"])?
        };
        let end = natural(&after["amount"])?;
        let d = if swap && i == 0 {
            start + natural(&intent["funded"])? - end
        } else if add {
            start - end
        } else {
            end - start
        };
        if !swap {
            if d < 0.into() {
                return Err(WRONG);
            }
            let own = &intent["bounds"][i];
            for limit in [&bound[i], own] {
                let n = natural(limit)?;
                if (add && d > n) || (!add && d < n) {
                    return Err(OUT);
                }
            }
        }
        moved.push(d)
    }
    if swap {
        if mints[0] == mints[1] {
            return Err("same-mint");
        }
        if moved[0] != natural(&intent["amountIn"])? {
            return Err("wrong-amount-in");
        }
        if moved[1] < natural(bound)? || moved[1] < natural(&intent["minimumAmountOut"])? {
            return Err(LOW);
        }
        Ok(
            object! {ok:true,spent:moved[0].to_string(),received:moved[1].to_string(),slot:sim["slot"].clone()},
        )
    } else {
        if moved.iter().all(|v| v == &0.into()) {
            return Err(WRONG);
        }
        Ok(
            object! {ok:true,moved:moved.iter().map(ToString::to_string).collect::<Vec<_>>(),slot:sim["slot"].clone()},
        )
    }
}
