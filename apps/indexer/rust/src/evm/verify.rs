//! Verify unknown contract pools in two bounded Multicall rounds. A pool
//! claiming a known factory is foreign unless that factory lists it back.
use super::*;
use crate::adapters::Snapshot;
use alloy_primitives::Bytes;
use alloy_sol_types::SolValue;
use std::num::NonZeroU32;

#[derive(Clone, Copy)]
pub struct Limits {
    pub members: NonZeroUsize,
    pub gas: NonZeroU32,
    pub batch: NonZeroUsize,
    pub rejected: NonZeroUsize,
    pub ttl_ms: NonZeroU64,
}
pub(crate) struct Call(Address, Vec<u8>);
pub(crate) fn ask(a: Address, signature: &str, params: &[Hash]) -> Call {
    let mut data = keccak256(signature)[..4].to_vec();
    for word in params {
        data.extend_from_slice(word)
    }
    Call(a, data)
}
pub(crate) fn address(word: Hash) -> Option<Address> {
    word[..12]
        .iter()
        .all(|&b| b == 0)
        .then(|| Address::from_slice(&word[12..]))
}
fn number(data: &[u8], at: usize) -> Result<usize> {
    let bytes = data.get(at..).and_then(|v| v.get(..32)).ok_or(Invalid)?;
    if bytes[..28].iter().any(|&b| b != 0) {
        return Err(Invalid);
    }
    Ok(u32::from_be_bytes(bytes[28..].try_into().map_err(|_| Invalid)?) as usize)
}
// Inspect only fixed words, never allocate based on a dynamic ABI length.
// A revert is a failed member.
fn answers(value: &Value, count: usize) -> Result<Vec<Option<Vec<u8>>>> {
    let data = hex::decode(raw(value)?).map_err(|_| Invalid)?;
    let array = number(&data, 0)?;
    if array != 32 || number(&data, array)? != count {
        return Err(Invalid);
    }
    let head = array.checked_add(32).ok_or(Invalid)?;
    let mut next = count
        .checked_mul(32)
        .and_then(|n| head.checked_add(n))
        .ok_or(Invalid)?;
    if next > data.len() {
        return Err(Invalid);
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let start = head
            .checked_add(number(&data, head + i * 32)?)
            .ok_or(Invalid)?;
        if start != next {
            return Err(Invalid);
        }
        let success = number(&data, start)?;
        if success > 1 || number(&data, start + 32)? != 64 {
            return Err(Invalid);
        }
        let offset = start + 64;
        let len = number(&data, offset)?;
        let bytes = data
            .get(offset + 32..)
            .and_then(|tail| tail.get(..len))
            .ok_or(Invalid)?;
        next = offset + 32 + len.div_ceil(32) * 32;
        if !data
            .get(offset + 32 + len..next)
            .is_some_and(|padding| padding.iter().all(|&b| b == 0))
        {
            return Err(Invalid);
        }
        out.push((success == 1).then(|| bytes.to_vec()));
    }
    if next != data.len() {
        return Err(Invalid);
    }
    Ok(out)
}
// Verifiers need exactly one return word.
fn words(answers: Vec<Option<Vec<u8>>>) -> Vec<Option<Hash>> {
    answers.into_iter().map(|a| a?.try_into().ok()).collect()
}
impl<E: Endpoint> Source<E> {
    fn members(&mut self, calls: &[Call], limits: Limits) -> Result<Vec<Option<Hash>>> {
        Ok(words(self.members_at(calls, limits, &json!("latest"))?))
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn balances(
        &mut self,
        pools: &[[Address; 3]],
        limits: Limits,
        tip: Block,
    ) -> Result<Vec<Option<Hash>>> {
        let calls = pools
            .iter()
            .flat_map(|[pool, a, b]| {
                let mut word = [0; 32];
                word[12..].copy_from_slice(pool.as_slice());
                [a, b].map(|token| ask(*token, "balanceOf(address)", &[word]))
            })
            .collect::<Vec<_>>();
        Ok(words(self.pinned(&calls, limits, tip)?))
    }
    /// Every answer is the state of one canonical block.
    #[cfg(feature = "live-store")]
    pub(crate) fn pinned(
        &mut self,
        calls: &[Call],
        limits: Limits,
        tip: Block,
    ) -> Result<Vec<Option<Vec<u8>>>> {
        self.members_at(
            calls,
            limits,
            &json!({"blockHash":hex::encode_prefixed(tip.hash),"requireCanonical":true}),
        )
    }

    fn members_at(
        &mut self,
        calls: &[Call],
        limits: Limits,
        block: &Value,
    ) -> Result<Vec<Option<Vec<u8>>>> {
        if calls.is_empty() {
            return Ok(vec![]);
        }
        if calls.len() <= limits.members.get() {
            let mut data = keccak256("aggregate3((address,bool,bytes)[])")[..4].to_vec();
            let members = calls
                .iter()
                .map(|Call(a, d)| (*a, true, Bytes::copy_from_slice(d)))
                .collect::<Vec<_>>();
            data.extend(members.abi_encode());
            let gas = u64::from(limits.gas.get())
                .checked_mul(calls.len() as u64)
                .ok_or(Invalid)?;
            let params = json!([{"to":"0xcA11bde05977b3631167028862bE2a173976CA11","gas":format!("{gas:#x}"),"data":hex::encode_prefixed(data)},block]);
            match request(&mut self.endpoints, "eth_call", params, |v| {
                answers(v, calls.len())
            }) {
                Err(TooLarge) if calls.len() == 1 => return Ok(vec![None]),
                Err(TooLarge) => (),
                other => return other,
            }
        }
        let (left, right) = calls.split_at(calls.len().div_ceil(2));
        let mut all = self.members_at(left, limits, block)?;
        all.extend(self.members_at(right, limits, block)?);
        Ok(all)
    }
    pub fn stable(
        &mut self,
        addresses: &[Address],
        limits: Limits,
    ) -> Result<BTreeMap<Address, bool>> {
        let calls = addresses
            .iter()
            .map(|&a| ask(a, "stable()", &[]))
            .collect::<Vec<_>>();
        let flags = self.members(&calls, limits)?;
        addresses
            .iter()
            .copied()
            .zip(flags)
            .map(|(a, word)| {
                let value = word.ok_or(Invalid)?;
                if value[..31] != [0; 31] || value[31] > 1 {
                    return Err(Invalid);
                }
                Ok((a, value[31] == 1))
            })
            .collect()
    }
    pub fn resolve(
        &mut self,
        unknown: &BTreeSet<Address>,
        sources: &mut Snapshot,
        limits: Limits,
        now: u64,
    ) -> Result<()> {
        while let Some(&(a, at)) = self.expiry.front() {
            if now.checked_sub(at).ok_or(Invalid)? <= limits.ttl_ms.get() {
                break;
            }
            self.rejected.remove(&a);
            self.expiry.pop_front();
        }
        let asked = unknown
            .iter()
            .filter(|a| !sources.contains_key(*a) && !self.rejected.contains(*a))
            .copied()
            .collect::<Vec<_>>();
        let factories = sources
            .iter()
            .filter_map(|(a, s)| Some((*a, s.strip_suffix("/factory")?.to_owned())))
            .collect::<BTreeMap<_, _>>();
        for batch in asked.chunks(limits.batch.get()) {
            let mut listings = vec![];
            let mut claims = vec![];
            if !factories.is_empty() {
                let calls = batch
                    .iter()
                    .flat_map(|&a| {
                        [
                            "factory()",
                            "token0()",
                            "token1()",
                            "fee()",
                            "tickSpacing()",
                            "stable()",
                        ]
                        .map(|name| ask(a, name, &[]))
                    })
                    .collect::<Vec<_>>();
                let first = self.members(&calls, limits)?;
                for (&a, words) in batch.iter().zip(first.chunks_exact(6)) {
                    let Some(owner) = words[0].and_then(address) else {
                        continue;
                    };
                    let Some(pair) = factories.get(&owner) else {
                        continue;
                    };
                    let request = match pair.as_str() {
                        "aerodrome/v2" if words[5] == Some([0; 32]) => {
                            ask(owner, "isPool(address)", &[a.into_word().0])
                        }
                        "uniswap/v3" | "pancake/v3" | "aerodrome/slipstream" | "ramses/v3" => {
                            let fee = matches!(pair.as_str(), "uniswap/v3" | "pancake/v3");
                            let (Some(x), Some(y), Some(key)) =
                                (words[1], words[2], words[if fee { 3 } else { 4 }])
                            else {
                                continue;
                            };
                            if address(x).is_none() || address(y).is_none() {
                                continue;
                            }
                            let sign = if !fee && key[29] & 128 != 0 { 255 } else { 0 };
                            if key[..29] != [sign; 29] {
                                continue;
                            }
                            ask(
                                owner,
                                if fee {
                                    "getPool(address,address,uint24)"
                                } else {
                                    "getPool(address,address,int24)"
                                },
                                &[x, y, key],
                            )
                        }
                        _ => continue,
                    };
                    listings.push(request);
                    claims.push((a, pair));
                }
                for ((a, pair), answer) in claims.into_iter().zip(self.members(&listings, limits)?)
                {
                    let expected = if pair == "aerodrome/v2" {
                        let mut yes = [0; 32];
                        yes[31] = 1;
                        yes
                    } else {
                        a.into_word().0
                    };
                    if answer == Some(expected) {
                        sources.insert(a, format!("{pair}/pool"));
                    }
                }
            }
            for &a in batch {
                if !sources.contains_key(&a) {
                    self.rejected.insert(a);
                    self.expiry.push_back((a, now));
                    if self.rejected.len() > limits.rejected.get()
                        && let Some((old, _)) = self.expiry.pop_front()
                    {
                        self.rejected.remove(&old);
                    }
                }
            }
        }
        Ok(())
    }
}
#[test]
fn bounded_returns() {
    let result = vec![
        (true, Bytes::copy_from_slice(&[7u8; 32])),
        (false, Bytes::new()),
    ]
    .abi_encode();
    assert_eq!(
        answers(&json!(hex::encode_prefixed(&result)), 2),
        Ok(vec![Some(vec![7; 32]), None])
    );
    assert_eq!(
        answers(&json!(hex::encode_prefixed(&result)), 3),
        Err(Invalid)
    );
    for n in 0..result.len() {
        assert_eq!(
            answers(&json!(hex::encode_prefixed(&result[..n])), 2),
            Err(Invalid)
        );
    }
}

#[test]
fn only_factory_confirmed_claims_enter_the_snapshot() {
    struct Replies(VecDeque<Value>);
    impl Endpoint for Replies {
        fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
            assert_eq!(method, "eth_call");
            assert_eq!(params[1], "latest");
            assert!(raw(&params[0]["data"])?.starts_with("82ad56cb"));
            self.0.pop_front().ok_or(Unavailable)
        }
    }
    fn replies(words: &[Hash]) -> Value {
        let items = words
            .iter()
            .map(|w| (true, Bytes::copy_from_slice(w)))
            .collect::<Vec<_>>();
        json!(hex::encode_prefixed(items.abi_encode()))
    }
    let limits = Limits {
        members: 12.try_into().unwrap(),
        gas: 500000.try_into().unwrap(),
        batch: 2.try_into().unwrap(),
        rejected: 1.try_into().unwrap(),
        ttl_ms: 5.try_into().unwrap(),
    };
    let factory = Address::repeat_byte(3);
    let pool = Address::repeat_byte(4);
    let fake = Address::repeat_byte(5);
    let word = pool.into_word().0;
    let claim = [
        factory.into_word().0,
        Address::repeat_byte(1).into_word().0,
        Address::repeat_byte(2).into_word().0,
        [0; 32],
        [0; 32],
        [0; 32],
    ];
    let answers = Replies(
        [
            replies(&claim.repeat(2)),
            replies(&[word, word]),
            replies(&claim),
            replies(&[fake.into_word().0]),
        ]
        .into(),
    );
    let mut source =
        Source::new(vec![answers], [[0; 32]].into(), 1, 1.try_into().unwrap()).unwrap();
    let mut known = Snapshot::from([(factory, "uniswap/v3/factory".into())]);
    let candidates = [pool, fake].into();
    for now in [0, 5] {
        source
            .resolve(&candidates, &mut known, limits, now)
            .unwrap();
        assert_eq!(known[&pool], "uniswap/v3/pool");
        assert!(!known.contains_key(&fake));
    }
    source.resolve(&candidates, &mut known, limits, 6).unwrap();
    assert_eq!(known[&fake], "uniswap/v3/pool");
}

#[cfg(all(test, feature = "live-store"))]
#[test]
fn balances_pin_both_token_reads_to_the_same_canonical_block() {
    struct Read;
    impl Endpoint for Read {
        fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
            assert_eq!(method, "eth_call");
            assert_eq!(
                params[1],
                json!({"blockHash":hex::encode_prefixed([7;32]),"requireCanonical":true})
            );
            let data = hex::decode(raw(&params[0]["data"])?).unwrap();
            let members = Vec::<(Address, bool, Bytes)>::abi_decode_validate(&data[4..]).unwrap();
            assert_eq!(members.len(), 2);
            for ((a, allow_failure, call), token) in members.iter().zip([1, 2]) {
                assert_eq!(*a, Address::repeat_byte(token));
                assert!(allow_failure);
                assert_eq!(&call[..4], &[0x70, 0xa0, 0x82, 0x31]);
                assert_eq!(&call[4..], Address::repeat_byte(3).into_word().as_slice());
            }
            Ok(json!(hex::encode_prefixed(
                vec![
                    (true, Bytes::copy_from_slice(&[9; 32])),
                    (false, Bytes::new())
                ]
                .abi_encode()
            )))
        }
    }
    let limits = Limits {
        members: 2.try_into().unwrap(),
        gas: 500000.try_into().unwrap(),
        batch: 1.try_into().unwrap(),
        rejected: 1.try_into().unwrap(),
        ttl_ms: 1000.try_into().unwrap(),
    };
    let mut source = Source::new(vec![Read], [[0; 32]].into(), 1, 1.try_into().unwrap()).unwrap();
    let values = source
        .balances(
            &[[3, 1, 2].map(Address::repeat_byte)],
            limits,
            Block {
                height: 11,
                hash: [7; 32],
            },
        )
        .unwrap();
    assert_eq!(values, vec![Some([9; 32]), None]);
}
