use super::*;
fn id(l: &V) -> (&str, &str) {
    (
        l["program"].as_str().unwrap_or_default(),
        l["name"].as_str().unwrap_or_default(),
    )
}
fn refuse(reason: &str, leaf: Option<&V>) -> V {
    object! {ok:false,reason:reason,index:leaf.map(|l|l["index"].clone())}
}
fn kind(l: &V) -> Option<Act> {
    match id(l) {
        (CPMM, "swapBaseInput") | (CLMM, "swapV2") | (DAMM, "swap") | (DLMM, "swap2") => {
            Some(Act::Swap)
        }
        (DLMM, "addLiquidityByStrategy2" | "removeLiquidityByRange2")
        | (DAMM, "addLiquidity" | "removeLiquidity")
        | (CLMM, "increaseLiquidityV2" | "decreaseLiquidityV2") => Some(Act::Liquidity),
        _ => None,
    }
}
pub(crate) fn intent(act: Act, leaves: &[V], wallet: &str) -> Result<V> {
    let mut acts = leaves.iter().filter(|l| kind(l) == Some(act));
    let swap = act == Act::Swap;
    let Some(main) = acts.next() else {
        if let Some(l) = leaves.iter().find(|l| l["program"] != BUDGET) {
            return Ok(refuse("other-instruction", Some(l)));
        }
        return Ok(refuse(if swap { "no-swap" } else { "no-liquidity" }, None));
    };
    if let Some(other) = acts.next() {
        return Ok(refuse(
            if swap {
                "several-swaps"
            } else {
                "several-liquidity"
            },
            Some(other),
        ));
    }
    let others = leaves
        .iter()
        .filter(|l| !std::ptr::eq(*l, main) && l["program"] != BUDGET);
    let a = &main["args"];
    let (program, name) = id(main);
    if swap {
        if program == CLMM && a["isBaseInput"] != true {
            return Ok(refuse("exact-out-swap", Some(main)));
        }
        let (signer, input, output) = if program == DLMM {
            ("user", "userInAccount", "userOutAccount")
        } else {
            ("payer", "inputAccount", "outputAccount")
        };
        if a[signer] != wallet {
            return Ok(refuse("other-signer", Some(main)));
        }
        let input = text(&a[input])?;
        let output = text(&a[output])?;
        let mut created = V::new_object();
        let mut moved = BigInt::default();
        let mut synced = false;
        for l in others {
            let x = &l["args"];
            match id(l) {
                (ATA, "createIdempotent")
                    if x["payer"] == wallet
                        && x["owner"] == wallet
                        && (x["account"] == input || x["account"] == output) =>
                {
                    created[text(&x["account"])?] = x["mint"].clone()
                }
                (SYSTEM, "transfer") if x["from"] == wallet && x["to"] == input => {
                    moved += natural(&x["lamports"])?
                }
                (TOKEN, "syncNative") if x["account"] == input => synced = true,
                _ => return Ok(refuse("other-instruction", Some(l))),
            }
        }
        let (n, min) = if program == CLMM {
            ("amount", "otherAmountThreshold")
        } else {
            ("amountIn", "minimumAmountOut")
        };
        return Ok(
            object! {ok:true,swap:{program:program,wallet:wallet,pool:text(&a["pool"])?,inputAccount:input,outputAccount:output,amountIn:text(&a[n])?,minimumAmountOut:text(&a[min])?,funded:if synced{moved.to_string()}else{"0".into()},created:created}},
        );
    }
    let add = matches!(
        name,
        "addLiquidityByStrategy2" | "addLiquidity" | "increaseLiquidityV2"
    );
    let (position, signer, accounts, mints, bounds) = match program {
        DLMM => (
            "position",
            "sender",
            ["userTokenX", "userTokenY"],
            ["mintX", "mintY"],
            ["amountX", "amountY"],
        ),
        DAMM => (
            "position",
            "owner",
            ["tokenAAccount", "tokenBAccount"],
            ["tokenAMint", "tokenBMint"],
            ["tokenAAmountThreshold", "tokenBAmountThreshold"],
        ),
        CLMM if add => (
            "personalPosition",
            "owner",
            ["tokenAccount0", "tokenAccount1"],
            ["mint0", "mint1"],
            ["amount0Max", "amount1Max"],
        ),
        CLMM => (
            "personalPosition",
            "owner",
            ["recipientAccount0", "recipientAccount1"],
            ["mint0", "mint1"],
            ["amount0Min", "amount1Min"],
        ),
        _ => return Err(BAD),
    };
    for l in others {
        let x = &l["args"];
        let fits = match id(l) {
            (DLMM, "initializePosition2") if add => {
                x["pool"] == a["pool"] && x["payer"] == wallet && x["owner"] == wallet
            }
            (DLMM, "closePosition2" | "closePositionIfEmpty") if !add => {
                x["sender"] == wallet && x["rentReceiver"] == wallet
            }
            _ => false,
        };
        if program != DLMM || !fits || x["position"] != a[position] {
            return Ok(refuse("other-instruction", Some(l)));
        }
    }
    if a[signer] != wallet || a[accounts[0]] == a[accounts[1]] {
        return Ok(refuse("other-signer", Some(main)));
    }
    let mut sides = vec![];
    let mut limits = vec![];
    for i in 0..2 {
        sides.push(object! {account:text(&a[accounts[i]])?,mint:text(&a[mints[i]])?});
        limits.push(if program == DLMM && !add {
            V::Null
        } else {
            a[bounds[i]].clone()
        });
    }
    Ok(
        object! {ok:true,intent:{kind:if add{"add"}else{"remove"},program:program,pool:text(&a["pool"])?,position:text(&a[position])?,wallet:wallet,sides:sides,bounds:limits}},
    )
}
