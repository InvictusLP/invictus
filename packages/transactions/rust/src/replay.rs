use super::*;
use evm::*;
use simulate::*;
fn evm_decode(a: &V) -> V {
    let mut registry = Registry::default();
    let mut simple = false;
    for e in a[0].members() {
        let c = match e[2][0].as_str().unwrap() {
            "0x095ea7b3" => Contract::Token,
            "0x414bf389" => Contract::Router,
            "0xd0e30db0" => Contract::Wrapped,
            "0x8d3c100a" => {
                simple = true;
                Contract::Manager(Mint::Fee)
            }
            "0x88316456" => Contract::Manager(Mint::Fee),
            "0x6d70c415" => Contract::Manager(Mint::Spacing),
            "0xb5007d1f" => Contract::Manager(Mint::Slipstream),
            _ => panic!(),
        };
        registry
            .register(e[0].as_str().unwrap(), e[1].as_str().unwrap(), c)
            .unwrap();
    }
    let mut limits = Limits::default();
    for (k, v) in a[3].entries() {
        let n = v.as_usize().unwrap();
        match k {
            "maxDepth" => limits.depth = n,
            "maxCalls" => limits.calls = n,
            "maxDecodedBytes" => limits.bytes = n,
            _ => panic!(),
        }
    }
    let mut result = decode(
        &registry,
        a[1].as_str().unwrap(),
        list(&a[2]).unwrap(),
        limits,
    );
    // tree.test.ts registers a test-only burn decoder that calls tokenId "id".
    if simple && result["ok"] == true {
        for leaf in result["leaves"].members_mut() {
            leaf["args"] = object! {id:leaf["args"]["tokenId"].clone()}
        }
    }
    result
}
fn port(a: &V) -> impl FnOnce(V) -> Result<V> + '_ {
    move |mut request| {
        // Rust also names what to measure, and refuses an answer that did not measure it.
        if a[1].has_key("bounds") {
            assert_eq!(request.remove("bounds"), a[1]["bounds"]);
            assert!(request.remove("assets").is_null());
        }
        assert_eq!(a[0]["request"], request);
        let mut answer = a[0]["answer"].clone();
        if a[1].has_key("bounds") && answer.is_object() {
            answer["balanceMismatch"] = false.into();
        }
        Ok(answer)
    }
}
// The TypeScript port reads logs only. Answer the added balance reads as an honest chain would:
// with the changes TypeScript found.
fn honest(a: &V, mut sent: V, expected: &V) -> V {
    let calls = sent["params"][0]["blockStateCalls"][0]["calls"].take();
    let calls = list(&calls).unwrap();
    let user = a[0]["calls"].len();
    let reads = (calls.len() - user) / 2;
    sent["params"][0]["blockStateCalls"][0]["calls"] = calls[reads..reads + user].to_vec().into();
    assert_eq!(a[1][0][0][0], sent);
    let mut raw = a[1][0][1].clone();
    let Ok(answers) = list(&raw[0]["calls"]).map(<[V]>::to_vec) else {
        return raw;
    };
    let read = |call: &V, after: bool| {
        let native = call["data"].as_str().unwrap().starts_with("0x4d2301cc");
        let mut n = BigInt::from(1) << 200;
        for change in expected["changes"].members().filter(|_| after) {
            if change["asset"] == call["to"] || (native && change["asset"] == "native") {
                n += amount(&change["delta"]).unwrap()
            }
        }
        object! {status:"0x1",gasUsed:"0x1",logs:[],returnData:format!("0x{n:064x}")}
    };
    let mut all: Vec<_> = calls[..reads].iter().map(|c| read(c, false)).collect();
    all.extend(answers);
    all.extend(calls[reads + user..].iter().map(|c| read(c, true)));
    raw[0]["calls"] = all.into();
    raw
}
fn run(name: &str, a: &V, expected: &V) -> Result<V> {
    let x = &a[0];
    let y = &a[1];
    let swap = name.contains("Swap");
    let act = if swap {
        solana::Act::Swap
    } else {
        solana::Act::Liquidity
    };
    let bound = &y[if swap { "minimumOut" } else { "confirmed" }];
    let rate = |v: &V| text(v).unwrap().parse().unwrap();
    Ok(match name {
        "feeOf" => {
            let (fee, net) = fee_of(&amount(x)?, rate(y))?;
            object! {fee:fee.to_string(),net:net.to_string()}
        }
        "chargeRate" => charge_rate(
            if x.is_null() {
                None
            } else if x["exempt"] == true {
                Some(Override::Exempt)
            } else {
                Some(Override::Custom(rate(&x["rateBillionths"])))
            },
            rate(y),
        )
        .to_string()
        .into(),
        "decodeCalls" => evm_decode(a),
        "positionIntent" => positions(list(x)?, y, &a[2], &a[3]),
        "swapIntent" => swaps(list(x)?, y, &a[2]),
        "swapBounds" => swap_bounds(list(x)?)?,
        "boundsFrom" => bounds(list(x)?, rate(y))?,
        "checkBounds" => check_bounds(list(x)?, list(y)?)?,
        "checkGrants" => check_grants(list(x)?, list(y)?)?,
        "ethSimulatePort" => {
            let mut result = eth_simulate(x, |sent| Ok(honest(a, sent, expected)))?;
            assert_eq!(result.remove("balanceMismatch"), false);
            // TypeScript reports no NFT. Of its fixtures only the recorded Ethereum close burns one of the wallet's.
            let burned = usize::from(x["chain"] == "eip155:1");
            assert_eq!(result.remove("nftOutflows").len(), burned);
            result
        }
        "verifySimulation" => {
            let mut result =
                verify(y, port(a)).unwrap_or_else(|reason| object! {ok:false,reason:reason});
            result["result"].remove("balanceMismatch");
            if result["result"].is_null() {
                result.remove("result");
            }
            result
        }
        "decodeSolanaTransaction" => solana::decode(
            &hex::decode(text(x)?).unwrap(),
            &solana::registry(list(y)?)?,
        ),
        "wireDigest" => solana::wire_digest(&hex::decode(text(x)?).unwrap()).into(),
        "tokenAccountOf" => solana::account(x)?,
        "createSolanaSimulationPort" => solana::simulation(
            &hex::decode(text(&x["wire"])?).unwrap(),
            list(&x["accounts"])?,
            |keys| {
                assert_eq!(V::from(keys), y[0][0][0]);
                Ok(y[0][1].clone())
            },
            |wire, keys, min| {
                assert_eq!(hex::encode(wire), y[1][0][0].as_str().unwrap());
                assert_eq!(V::from(keys), y[1][0][1]);
                assert_eq!(min, y[1][0][2].as_u64().unwrap());
                Ok(y[1][1].clone())
            },
        )?,
        "liquidityIntent" | "solanaSwap" => solana::intent(act, list(x)?, text(y)?)?,
        "reviewSolanaSwap" | "reviewSolanaLiquidity" => {
            let wire = hex::decode(text(&y["wire"])?).unwrap();
            let allowed = solana::registry(list(&y["registry"])?)?;
            let wallet = text(&y["wallet"])?;
            // TypeScript confirms only the bound: confirm what the act encodes and the simulation pays.
            let decoded = solana::decode(&wire, &allowed);
            let read = list(&decoded["leaves"])
                .and_then(|leaves| solana::intent(act, leaves, wallet))
                .unwrap_or(V::Null);
            // These TypeScript review fixtures have no priority fee. Check the extra
            // Rust field separately and compare every original field with TypeScript.
            let confirmation = solana::Confirmation {
                bound,
                pool: read[if swap { "swap" } else { "intent" }]["pool"]
                    .as_str()
                    .unwrap_or_default(),
                amount_in: read["swap"]["amountIn"].as_str(),
                output_mint: read["swap"]["outputAccount"]
                    .as_str()
                    .and_then(|out| a[0]["answer"]["accounts"][out]["after"]["mint"].as_str()),
                deposit: None,
                base_lamports: 5000,
                confirmed_lamports: 5000,
                cap_lamports: 5000,
                referral: None,
            };
            match solana::review(act, &wire, &allowed, wallet, confirmation, port(a)) {
                Ok(mut result) => {
                    assert_eq!(result.remove("feeLamports"), "5000");
                    result
                }
                Err(solana::ReviewError::Decode(refusal)) => {
                    object! {ok:false,stage:"decode",refusal:refusal}
                }
                Err(solana::ReviewError::Intent(reason)) => {
                    object! {ok:false,stage:"intent",reason:reason}
                }
                Err(solana::ReviewError::Simulation(reason)) => {
                    object! {ok:false,stage:"simulation",reason:reason}
                }
                Err(other) => panic!("unexpected review refusal: {other:?}"),
            }
        }
        "verifySwapSimulation" | "verifyLiquiditySimulation" => solana::verify(
            act,
            text(&y["wire"])?,
            &y[if swap { "swap" } else { "liquidity" }],
            bound,
            port(a),
        )
        .unwrap_or_else(|reason| object! {ok:false,reason:reason}),
        _ => return Err("solana"),
    })
}
#[test]
fn vectors() {
    let mut count = 0;
    let mut stricter = 0;
    let mut rows = include_str!("../tests/fixtures/vectors.jsonl").lines();
    let strings = jzon::parse(rows.next().unwrap()).unwrap();
    fn expand(v: &mut V, strings: &V) {
        if let Some(i) = v.as_str().and_then(|s| s.strip_prefix('$')) {
            *v = strings[i.parse::<usize>().unwrap()].clone()
        } else {
            for child in v.members_mut() {
                expand(child, strings)
            }
            for (_, child) in v.entries_mut() {
                expand(child, strings)
            }
        }
    }
    for (i, line) in rows.enumerate() {
        let mut v = jzon::parse(line).unwrap();
        expand(&mut v, &strings);
        let name = v[0].to_string();
        let name = name.as_str();
        let mut result = run(name, &v[1], &v[2]);
        // TypeScript compares the encoded limit only with the simulation. Rust refuses one weaker than
        // the confirmed limit: replay those with the encoded limit confirmed and compare the rest.
        let (field, encoded, reason) = match name {
            "verifySwapSimulation" => (
                "minimumOut",
                &v[1][1]["swap"]["minimumAmountOut"],
                "below-minimum-out",
            ),
            "reviewSolanaSwap" => (
                "minimumOut",
                &v[2]["swap"]["minimumAmountOut"],
                "below-minimum-out",
            ),
            _ => (
                "confirmed",
                &v[1][1]["liquidity"]["bounds"],
                "outside-bounds",
            ),
        };
        if !encoded.is_null()
            && result
                .as_ref()
                .is_ok_and(|r| *r != v[2] && r["reason"] == reason)
        {
            stricter += 1;
            // A removal that encodes no minimum cannot be confirmed at all.
            if encoded.members().any(V::is_null) {
                continue;
            }
            let encoded = encoded.clone();
            v[1][1][field] = encoded;
            result = run(name, &v[1], &v[2]);
        }
        if result == Err("solana") {
            continue;
        }
        let got = result.unwrap_or_else(|e| object! {error:e});
        assert_eq!(got, v[2], "{} line {}", v[0], i + 2);
        count += 1;
    }
    assert_eq!(stricter, 16, "vectors stricter than TypeScript");
    println!("{count} vectors");
}
