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

fn check(calls: Vec<V>, op: Operation<'_>) -> Review<V> {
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
        |_, _, _| Some([INPUT.into(), OUTPUT.into()]),
        |_| {
            Ok(
                object! {block:"1",gasUsed:"1",reverted:false,grants:[],nftOutflows:[],changes:[{asset:INPUT,delta:"-100"},{asset:OUTPUT,delta:"100"}]},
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

fn decrease() -> Vec<V> {
    vec![
        call(MANAGER, "0c49ccbe", &[7, 10, 0, 0, 20]),
        call(MANAGER, "fc6f7865", &[7, 1, 100, 100]),
    ]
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
        "0xddf252ad1be2c89b69c2b068fc378daafcb7c0b9fed2e0b5ec0eec6ee8bb53b6",
        format!("0x{:064x}",1),format!("0x{to:064x}"),format!("0x{id:064x}")
    ],data:"0x"}
}

#[test]
fn outgoing_nft() {
    let calls = vec![call(MANAGER, "fc6f7865", &[7, 1, 100, 100])];
    let req = object! {chain:"eip155:1",from:WALLET,calls:calls};
    let result = crate::simulate::eth_simulate(&req, |_| {
        Ok(jzon::array![{
            number:"0x1",calls:[{status:"0x1",gasUsed:"0x1",logs:[transfer(9,7)]}]
        }])
    })
    .unwrap();
    assert_eq!(result["nftOutflows"].len(), 1);
}

fn close(logs: Vec<V>, burn: bool) -> Review<V> {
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
        |_, _, _| None,
        |input| {
            crate::simulate::eth_simulate(&input, |_| {
                let mut answers =
                    vec![object! {status:"0x1",gasUsed:"0x1",logs:[]}; input["calls"].len()];
                answers.last_mut().unwrap()["logs"] = logs.into();
                Ok(vec![object! {number:"0x1",calls:answers}].into())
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
fn malformed_transfer_is_unreadable() {
    let mut log = transfer(0, 7);
    log["data"] = "0x00".into();
    assert_eq!(close(vec![log], true), Err(ReviewError::Invalid(BAD)));
}
