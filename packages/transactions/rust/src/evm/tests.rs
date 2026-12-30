use super::*;

const WALLET: &str = "0x0000000000000000000000000000000000000001";
const INPUT: &str = "0x0000000000000000000000000000000000000002";
const OUTPUT: &str = "0x0000000000000000000000000000000000000003";
const ROUTER: &str = "0x0000000000000000000000000000000000000004";
const MANAGER: &str = "0x0000000000000000000000000000000000000005";

fn call(to: &str, selector: &str, words: &[u64]) -> V {
    let data = words
        .iter()
        .fold(format!("0x{selector}"), |s, n| format!("{s}{n:064x}"));
    object! {to:to,data:data,value:"0"}
}

fn swap(exact_in: bool, bound: u64, deadline: u64) -> Vec<V> {
    vec![
        call(INPUT, "095ea7b3", &[4, if exact_in { 100 } else { bound }]),
        call(
            ROUTER,
            if exact_in { "414bf389" } else { "db3e2198" },
            &[2, 3, 500, 1, deadline, 100, bound, 0],
        ),
    ]
}

fn mint(a: u64, b: u64) -> Vec<V> {
    vec![
        call(INPUT, "095ea7b3", &[5, 100]),
        call(
            MANAGER,
            "88316456",
            &[2, 3, 500, 0, 10, 100, 0, a, b, 1, 20],
        ),
    ]
}

fn owned(owner: &str) -> Position {
    Position {
        owner: owner.into(),
        tokens: [INPUT.into(), OUTPUT.into()],
    }
}

fn check(calls: Vec<V>, op: Operation<'_>) -> Review<V> {
    check_position(calls, op, Some(owned(WALLET)))
}

fn check_position(calls: Vec<V>, op: Operation<'_>, found: Option<Position>) -> Review<V> {
    let mut registry = Registry::default();
    for (addr, contract) in [
        (INPUT, Contract::Token),
        (ROUTER, Contract::Router),
        (MANAGER, Contract::Manager(Mint::Fee)),
    ] {
        registry.register("eip155:1", addr, contract)?;
    }
    let request = object! {chain:"eip155:1",from:WALLET,calls:calls,allowances:[],bounds:[
    {asset:INPUT,maxOut:"110",minIn:"0"},{asset:OUTPUT,maxOut:"0",minIn:"90"}]};
    verify_confirmed(
        &registry,
        op,
        Window {
            now: 10,
            expires_at: 20,
        },
        &request,
        &request,
        |_, _, _| found.clone(),
        |_| {
            Ok(
                object! {block:"1",gasUsed:"1",reverted:false,balanceMismatch:false,grants:[],nftOutflows:[],changes:[{asset:INPUT,delta:"-100"},{asset:OUTPUT,delta:"100"}]},
            )
        },
    )
}

fn swaps() -> Operation<'static> {
    const QUOTE: U256 = U256::from_limbs([100, 0, 0, 0]);
    Operation::Swaps {
        quotes: &[QUOTE],
        slippage_ppb: 100_000_000,
    }
}

fn position() -> Operation<'static> {
    const MIN: U256 = U256::from_limbs([90, 0, 0, 0]);
    Operation::Positions {
        minimums: &[[MIN, U256::ZERO]],
    }
}

#[test]
fn zero_swap_minimum() {
    assert_eq!(
        check(swap(true, 0, 20), swaps()),
        Err(ReviewError::ZeroMinimum(0))
    );
}

#[test]
fn loose_swap_minimum() {
    assert_eq!(
        check(swap(true, 89, 20), swaps()),
        Err(ReviewError::LooseMinimum(0))
    );
    assert_eq!(check(swap(true, 90, 20), swaps()).unwrap()["ok"], true);
}

#[test]
fn loose_swap_maximum() {
    assert_eq!(
        check(swap(false, 111, 20), swaps()),
        Err(ReviewError::LooseMaximum(0))
    );
    assert_eq!(check(swap(false, 110, 20), swaps()).unwrap()["ok"], true);
    let mut calls = swap(false, 111, 20);
    for c in &mut calls {
        c["data"] = text(&c["data"])
            .unwrap()
            .replace(&format!("{:064x}", 111), &"ff".repeat(32))
            .into();
    }
    assert_eq!(check(calls, swaps()), Err(ReviewError::UnlimitedInput(0)));
}

#[test]
fn exact_output_takes_no_price_limit() {
    let limited = |exact_in: bool, limit: &str| {
        let mut calls = swap(exact_in, if exact_in { 90 } else { 110 }, 20);
        let data = text(&calls[1]["data"]).unwrap();
        calls[1]["data"] = format!("{}{limit:0>64}", &data[..data.len() - 64]).into();
        check(calls, swaps())
    };
    for limit in ["1", "1000276a4", &"f".repeat(40)] {
        assert_eq!(limited(false, limit), Err(ReviewError::PriceLimit(0)));
        // An exact input keeps its enforced output minimum under any price limit.
        assert_eq!(limited(true, limit).unwrap()["ok"], true);
    }
    assert_eq!(limited(false, "0").unwrap()["ok"], true);
}

#[test]
fn position_calls_need_a_position_the_wallet_owns() {
    let increase = vec![
        call(INPUT, "095ea7b3", &[5, 100]),
        call(MANAGER, "219f5d17", &[7, 100, 0, 90, 0, 20]),
    ];
    let mut decrease = decrease();
    decrease[0] = call(MANAGER, "0c49ccbe", &[7, 10, 90, 0, 20]);
    for calls in [increase, decrease] {
        let read = |found| check_position(calls.clone(), position(), found);
        assert_eq!(read(Some(owned(WALLET))).unwrap()["ok"], true);
        assert_eq!(
            read(Some(owned(OUTPUT))),
            Err(ReviewError::ForeignPosition("7".into()))
        );
        assert!(read(None).is_err());
    }
}

fn decrease() -> Vec<V> {
    vec![
        call(MANAGER, "0c49ccbe", &[7, 10, 0, 0, 20]),
        call(MANAGER, "fc6f7865", &[7, 1, 100, 100]),
    ]
}

#[test]
fn position_spending_cannot_exceed_the_confirmed_cap() {
    let mut calls = mint(90, 0);
    calls[0] = call(INPUT, "095ea7b3", &[5, 111]);
    for manager in [
        call(
            MANAGER,
            "88316456",
            &[2, 3, 500, 0, 10, 111, 0, 90, 0, 1, 20],
        ),
        call(MANAGER, "219f5d17", &[7, 111, 0, 90, 0, 20]),
    ] {
        calls[1] = manager;
        assert!(matches!(
            check(calls.clone(), position()),
            Err(ReviewError::ConfirmedBalances(_))
        ));
    }
    let mut twice = mint(90, 0);
    twice.extend(mint(90, 0));
    assert!(matches!(
        check(
            twice,
            Operation::Positions {
                minimums: &[[U256::from(90), U256::ZERO]; 2]
            }
        ),
        Err(ReviewError::ConfirmedBalances(_))
    ));
}

#[test]
fn collect_must_pay_the_decrease_minimum_and_v4_is_unsupported() {
    let mut calls = decrease();
    calls[0] = call(MANAGER, "0c49ccbe", &[7, 10, 90, 0, 20]);
    calls[1] = call(MANAGER, "fc6f7865", &[7, 1, 89, 100]);
    assert_eq!(
        check(calls, position()),
        Err(ReviewError::LooseCollect { step: 0, side: 0 })
    );
    assert!(matches!(
        check(vec![call(MANAGER, "dd46508f", &[64, 20, 0])], position()),
        Err(ReviewError::Decode(_))
    ));
}

#[test]
fn zero_position_minimums() {
    assert_eq!(
        check(
            mint(90, 0),
            Operation::Positions {
                minimums: &[[U256::ZERO; 2]]
            }
        ),
        Err(ReviewError::ZeroConfirmedMinimum(0))
    );
    let increase = vec![
        call(INPUT, "095ea7b3", &[5, 100]),
        call(MANAGER, "219f5d17", &[7, 100, 0, 0, 0, 20]),
    ];
    for calls in [mint(0, 0), increase, decrease()] {
        assert_eq!(check(calls, position()), Err(ReviewError::ZeroMinimum(0)));
    }
    assert_eq!(
        check(mint(89, 0), position()),
        Err(ReviewError::LoosePositionMinimum { step: 0, side: 0 })
    );
    assert_eq!(check(mint(90, 0), position()).unwrap()["ok"], true);
    assert_eq!(
        check(mint(90, 0), Operation::Positions { minimums: &[] }),
        Err(ReviewError::BoundCount)
    );
}

#[test]
fn each_swap_needs_a_quote_and_confirmed_balances_still_hold() {
    let mut calls = swap(true, 90, 20);
    calls.extend(swap(true, 90, 20));
    assert_eq!(check(calls, swaps()), Err(ReviewError::BoundCount));
    let quotes = [U256::from(100)];
    let policy = |slippage_ppb| Operation::Swaps {
        quotes: &quotes,
        slippage_ppb,
    };
    assert!(matches!(
        check(swap(true, 89, 20), policy(110_000_000)),
        Err(ReviewError::ConfirmedBalances(_))
    ));
    assert_eq!(
        check(swap(true, 90, 20), policy(1_000_000_001)),
        Err(ReviewError::InvalidSlippage)
    );
}

proptest::proptest! {
    #[test]
    fn slippage_matches_enumerated_deviations(quote in 1u32..500, ppb in 0u32..=1_000_000_000) {
        let allowed = (0..=quote).rev().find(|&n|
            u64::from(n)*1_000_000_000 <= u64::from(quote)*u64::from(ppb)
        ).unwrap();
        for (exact_in,expected) in [(true,quote-allowed),(false,quote+allowed)] {
            proptest::prop_assert_eq!(swap_limit(U256::from(quote),ppb,exact_in).unwrap(),BigInt::from(expected));
        }
    }
}

#[test]
fn expired_swap() {
    assert_eq!(
        check(swap(true, 90, 9), swaps()),
        Err(ReviewError::DeadlinePassed(0))
    );
    for deadline in [10, 20] {
        assert_eq!(
            check(swap(true, 90, deadline), swaps()).unwrap()["ok"],
            true
        );
    }
    assert_eq!(
        check(swap(false, 110, 21), swaps()),
        Err(ReviewError::DeadlineAfterExpiry(0))
    );
}

#[test]
fn position_deadline_cannot_outlive_the_operation() {
    let mut calls = mint(90, 0);
    calls[1] = call(
        MANAGER,
        "88316456",
        &[2, 3, 500, 0, 10, 100, 0, 90, 0, 1, 21],
    );
    assert_eq!(
        check(calls, position()),
        Err(ReviewError::DeadlineAfterExpiry(0))
    );
}

fn transfer(to: u64, id: u64) -> V {
    object! {address:MANAGER,topics:[
        "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
        format!("0x{:064x}",1),format!("0x{to:064x}"),format!("0x{id:064x}")
    ],data:"0x"}
}

fn balances(req: &V, user: Vec<V>, delta: i64, native: i64) -> V {
    let calls = list(&req["params"][0]["blockStateCalls"][0]["calls"]).unwrap();
    let count = (calls.len() - user.len()) / 2;
    let probe = |c: &V, after: bool| {
        let change = match text(&c["to"]).unwrap() {
            INPUT => delta,
            OUTPUT => 0,
            _ => native,
        };
        let n = 1000 + if after { change } else { 0 };
        object! {status:"0x1",gasUsed:"0x9",logs:[],returnData:format!("0x{n:064x}")}
    };
    let mut answers: Vec<_> = calls[..count].iter().map(|c| probe(c, false)).collect();
    answers.extend(user);
    answers.extend(calls[calls.len() - count..].iter().map(|c| probe(c, true)));
    vec![object! {number:"0x5",calls:answers}].into()
}

fn measured(logged: Option<u64>, delta: i64, native: i64, corrupt: bool) -> Result<V> {
    let req = object! {chain:"eip155:1",from:WALLET,calls:[call(MANAGER,"fc6f7865",&[7,1,100,100])],bounds:[{asset:INPUT,maxOut:"100",minIn:"0"}]};
    crate::simulate::eth_simulate(&req, |sent| {
        let logs: Vec<_> = logged
            .map(|n| {
                object! {address:INPUT,topics:[
                    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                    format!("0x{:064x}",1),format!("0x{:064x}",2)
                ],data:format!("0x{n:064x}")}
            })
            .into_iter()
            .collect();
        let mut raw = balances(
            &sent,
            vec![object! {status:"0x1",gasUsed:"0x2",logs:logs}],
            delta,
            native,
        );
        if corrupt {
            raw[0]["calls"][0]["returnData"] = "0x01".into();
        }
        Ok(raw)
    })
}

#[test]
fn forged_omitted_taxed_and_rebased_transfers_cannot_pass() {
    for (logged, delta, native) in [
        (Some(10), 0, 0),
        (None, -10, 0),
        (Some(10), -12, 0),
        (None, 10, 0),
        (None, 0, -1),
    ] {
        let result = measured(logged, delta, native, false).unwrap();
        assert_eq!(result["balanceMismatch"], true);
        let movement = if native != 0 { native } else { delta };
        if movement == 0 {
            assert_eq!(result["changes"].len(), 0)
        } else {
            assert_eq!(result["changes"][0]["delta"], movement.to_string())
        }
    }
    let result = measured(Some(10), -10, 0, false).unwrap();
    assert_eq!(result["gasUsed"], "2");
    assert_eq!(result["changes"][0]["delta"], "-10");
    assert!(measured(None, 0, 0, true).is_err());
}

#[test]
fn log_only_assets_are_measured_in_the_same_run_as_the_calls() {
    let req =
        object! {chain:"eip155:1",from:WALLET,calls:[call(MANAGER,"fc6f7865",&[7,1,100,100])]};
    let mut runs = 0;
    let result = crate::simulate::eth_simulate(&req, |sent| {
        runs += 1;
        let calls = list(&sent["params"][0]["blockStateCalls"][0]["calls"])?;
        assert_eq!(calls.len(), 1 + 2 * runs);
        assert_eq!(calls[0]["data"], format!("0x4d2301cc{:064x}", 1));
        assert_eq!(calls[..runs], calls[runs + 1..]);
        assert_eq!(calls[runs]["to"], MANAGER);
        if runs == 2 {
            assert_eq!(calls[1]["to"], INPUT);
            assert_eq!(calls[1]["data"], format!("0x70a08231{:064x}", 1));
        }
        let log = object! {address:INPUT,topics:[
            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
            format!("0x{:064x}",1),format!("0x{:064x}",2)
        ],data:format!("0x{:064x}",4)};
        Ok(balances(
            &sent,
            vec![object! {status:"0x1",gasUsed:"0x2",logs:[log]}],
            -4,
            0,
        ))
    })
    .unwrap();
    assert_eq!(runs, 2);
    assert_eq!(result["changes"][0]["delta"], "-4");
}

#[test]
fn balance_disagreement_blocks_review_even_inside_wallet_caps() {
    let req = object! {chain:"eip155:1",from:WALLET,calls:[],allowances:[],bounds:[{asset:INPUT,maxOut:"100",minIn:"0"}]};
    let result = crate::simulate::verify(&req, |_| measured(Some(10), -12, 0, false)).unwrap();
    assert_eq!(result["ok"], false);
    assert_eq!(result["reason"], "balance-mismatch");
    assert_eq!(result["result"]["changes"][0]["delta"], "-12");
}

#[test]
fn measurements_are_mandatory_bounded_and_stable() {
    let mut req = object! {chain:"eip155:1",from:WALLET,calls:[call(MANAGER,"fc6f7865",&[7,1,100,100])],assets:[INPUT]};
    for invalid in [
        object! {status:"0x0",gasUsed:"0x1",logs:[],returnData:format!("0x{:064x}",0)},
        object! {status:"0x1",gasUsed:"0x1",logs:[],returnData:"0x"},
        object! {status:"0x1",gasUsed:"0x1",logs:[transfer(9,7)],returnData:format!("0x{:064x}",0)},
    ] {
        let result = crate::simulate::eth_simulate(&req, |sent| {
            let mut raw = balances(
                &sent,
                vec![object! {status:"0x1",gasUsed:"0x2",logs:[]}],
                0,
                0,
            );
            let calls = &mut raw[0]["calls"];
            let last = calls.len() - 1;
            calls[last] = invalid.clone();
            Ok(raw)
        });
        assert!(result.is_err());
    }
    req["assets"] = (1..=128)
        .map(|i| format!("0x{i:040x}"))
        .collect::<Vec<_>>()
        .into();
    assert!(
        crate::simulate::eth_simulate(&req, |_| panic!("exceeded the request budget")).is_err()
    );
}

#[test]
fn outgoing_nft() {
    let calls = vec![call(MANAGER, "fc6f7865", &[7, 1, 100, 100])];
    let req = object! {chain:"eip155:1",from:WALLET,calls:calls};
    let result = crate::simulate::eth_simulate(&req, |sent| {
        let user = vec![object! {status:"0x1",gasUsed:"0x1",logs:[transfer(9,7)]}];
        Ok(balances(&sent, user, 0, 0))
    })
    .unwrap();
    assert_eq!(result["nftOutflows"].len(), 1);
}

fn close(logs: Vec<V>, burn: bool) -> Review<V> {
    close_measured(logs, burn, 0, Some(owned(WALLET)))
}

fn close_measured(logs: Vec<V>, burn: bool, delta: i64, found: Option<Position>) -> Review<V> {
    let mut registry = Registry::default();
    registry.register("eip155:1", MANAGER, Contract::Manager(Mint::Fee))?;
    let mut calls = decrease();
    calls[0] = call(MANAGER, "0c49ccbe", &[7, 10, 90, 0, 20]);
    if burn {
        calls.push(call(MANAGER, "42966c68", &[7]));
    }
    let req = object! {chain:"eip155:1",from:WALLET,calls:calls,bounds:[],allowances:[]};
    verify_confirmed(
        &registry,
        position(),
        Window {
            now: 10,
            expires_at: 20,
        },
        &req,
        &req,
        |_, _, _| found.clone(),
        |input| {
            crate::simulate::eth_simulate(&input, |sent| {
                let mut answers =
                    vec![object! {status:"0x1",gasUsed:"0x1",logs:[]}; input["calls"].len()];
                answers.last_mut().unwrap()["logs"] = logs.clone().into();
                Ok(balances(&sent, answers, delta, 0))
            })
        },
    )
}

#[test]
fn only_one_matching_burn_per_close() {
    let accepted = close(vec![transfer(0, 7)], true).unwrap();
    assert_eq!(accepted["result"]["nftOutflows"][0]["tokenId"], "7");
    let mut other = transfer(0, 7);
    other["address"] = INPUT.into();
    for (logs, burn) in [
        (vec![transfer(9, 7)], true),
        (vec![transfer(0, 8)], true),
        (vec![transfer(0, 7)], false),
        (vec![other], true),
        (vec![transfer(0, 7), transfer(0, 7)], true),
    ] {
        assert!(matches!(
            close(logs, burn),
            Err(ReviewError::UnconfirmedNft(_))
        ));
    }
}

#[test]
fn a_silent_drain_of_a_pool_token_refuses_the_review() {
    let Err(ReviewError::Simulation(refusal)) =
        close_measured(vec![transfer(0, 7)], true, -1, Some(owned(WALLET)))
    else {
        panic!("a balance that fell without a log was accepted")
    };
    assert_eq!(refusal["reason"], "balance-mismatch");
    assert_eq!(
        close_measured(vec![transfer(0, 7)], true, 0, None),
        Err(ReviewError::Invalid("unknown-pool-tokens"))
    );
}

#[test]
fn a_token_that_first_logs_in_the_second_run_refuses() {
    let req =
        object! {chain:"eip155:1",from:WALLET,calls:[call(MANAGER,"fc6f7865",&[7,1,100,100])]};
    let mut runs = 0;
    let result = crate::simulate::eth_simulate(&req, |sent| {
        runs += 1;
        let log = object! {address:format!("0x{:040x}",100+runs),topics:[
            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
            format!("0x{:064x}",1),format!("0x{:064x}",2)
        ],data:format!("0x{:064x}",0)};
        let user = vec![object! {status:"0x1",gasUsed:"0x2",logs:[log]}];
        Ok(balances(&sent, user, 0, 0))
    });
    assert_eq!(result, Err("unmeasured-asset"));
    assert_eq!(runs, 2);
}

#[test]
fn an_unmeasured_simulation_is_unreadable() {
    let req = object! {chain:"eip155:1",from:WALLET,calls:[],allowances:[],bounds:[]};
    let answer = object! {block:"1",gasUsed:"1",reverted:false,grants:[],nftOutflows:[],changes:[]};
    assert_eq!(crate::simulate::verify(&req, |_| Ok(answer)), Err(BAD));
}

#[test]
fn a_removal_funds_only_its_guaranteed_payout_to_a_later_mint() {
    // The cap is 110: a mint of 150 passes only when the decrease before it must pay 40 or more.
    for (least, collected, passes) in [(40, 40, true), (39, 100, false), (40, 39, false)] {
        let mut calls = vec![
            call(MANAGER, "0c49ccbe", &[7, 10, least, 0, 20]),
            call(MANAGER, "fc6f7865", &[7, 1, collected, 100]),
            call(INPUT, "095ea7b3", &[5, 150]),
        ];
        calls.push(call(
            MANAGER,
            "88316456",
            &[2, 3, 500, 0, 10, 150, 0, 90, 0, 1, 20],
        ));
        let result = check(
            calls,
            Operation::Positions {
                minimums: &[[U256::from(1), U256::ZERO], [U256::from(90), U256::ZERO]],
            },
        );
        assert_eq!(result.is_ok(), passes, "{result:?}");
        assert!(passes || matches!(result, Err(ReviewError::ConfirmedBalances(_))));
    }
}

#[test]
fn malformed_transfer_is_unreadable() {
    let mut log = transfer(0, 7);
    log["data"] = "0x00".into();
    assert_eq!(close(vec![log], true), Err(ReviewError::Invalid(BAD)));
}

#[test]
fn a_recorded_close_reads_as_its_payouts_and_its_burn() {
    let recorded = jzon::parse(include_str!(
        "../../tests/fixtures/ethereum-position-close.json"
    ))
    .unwrap();
    let paid = [
        (
            "0x77e06c9eccf2e797fd462a92b6d7642ef85b0a44",
            19_188_991_746u64,
        ),
        ("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 52_116_745),
    ];
    let req = object! {chain:"eip155:1",from:recorded["from"].clone(),calls:[call(MANAGER,"fc6f7865",&[7,1,100,100])],assets:[paid[0].0,paid[1].0]};
    let result = crate::simulate::eth_simulate(&req, |sent| {
        let calls = list(&sent["params"][0]["blockStateCalls"][0]["calls"])?;
        let read = |c: &V, after: bool| {
            let gain = paid.iter().find(|p| after && c["to"] == p.0);
            let n = 1000 + gain.map_or(0, |p| p.1);
            object! {status:"0x1",gasUsed:"0x1",logs:[],returnData:format!("0x{n:064x}")}
        };
        let mut answers: Vec<_> = calls[..3].iter().map(|c| read(c, false)).collect();
        answers.push(object! {status:recorded["status"].clone(),gasUsed:recorded["gasUsed"].clone(),logs:recorded["logs"].clone()});
        answers.extend(calls[4..].iter().map(|c| read(c, true)));
        Ok(vec![object! {number:"0x5",calls:answers}].into())
    })
    .unwrap();
    assert_eq!(result["balanceMismatch"], false);
    assert_eq!(result["changes"].len(), 2);
    for (change, (asset, delta)) in result["changes"].members().zip(paid) {
        assert_eq!(change["asset"], asset);
        assert_eq!(change["delta"], delta.to_string());
    }
    let burn = recorded["logs"].members().last().unwrap();
    let [nft] = list(&result["nftOutflows"]).unwrap() else {
        panic!("one burn")
    };
    assert_eq!(nft["token"], burn["address"]);
    assert_eq!(nft["tokenId"], "1430099");
    assert_eq!(nft["to"], format!("0x{:040}", 0));
    assert_eq!(result["grants"].len(), 0);
}

#[test]
fn selectors_are_the_hashes_of_the_signatures() {
    use Contract::*;
    let selector = |s: &str| format!("0x{}", hex::encode(&alloy_primitives::keccak256(s)[..4]));
    let mint = |kind: &str, tail: &str| {
        format!(
            "mint((address,address,{kind},int24,int24,uint256,uint256,uint256,uint256,address,uint256{tail}))"
        )
    };
    for (contract, signature) in [
        (Token, "approve(address,uint256)"),
        (Wrapped, "deposit()"),
        (Wrapped, "withdraw(uint256)"),
        (
            Router,
            "exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))",
        ),
        (
            Router,
            "exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160))",
        ),
        (Manager(Mint::Fee), &mint("uint24", "")),
        (Manager(Mint::Spacing), &mint("int24", "")),
        (Manager(Mint::Slipstream), &mint("int24", ",uint160")),
        (
            Manager(Mint::Fee),
            "increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256))",
        ),
        (
            Manager(Mint::Fee),
            "decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))",
        ),
        (
            Manager(Mint::Fee),
            "collect((uint256,address,uint128,uint128))",
        ),
        (Manager(Mint::Fee), "burn(uint256)"),
    ] {
        // One stray byte: a listed selector fails on its arguments, an unlisted one before them.
        let read = arguments(contract, &selector(signature), &[0]);
        assert_eq!(read.err(), Some(INVALID), "{signature}");
    }
    assert_eq!(selector("multicall(bytes[])"), "0xac9650d8");
    assert_eq!(selector("getEthBalance(address)"), "0x4d2301cc");
    assert_eq!(selector("balanceOf(address)"), "0x70a08231");
}
