//! Verify unknown contract pools in bounded Multicall rounds. A pool claiming
//! a known factory is foreign unless that factory lists it back. Evidence that
//! could not be read is unresolved, never foreign.
use super::*;
use crate::{
    adapters::Snapshot,
    batch::{Currency, Draft, Registration},
};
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
fn packed(calls: &[Call], gas: u64, block: &Value) -> Value {
    let mut data = keccak256("aggregate3((address,bool,bytes)[])")[..4].to_vec();
    let members = calls
        .iter()
        .map(|Call(a, d)| (*a, true, Bytes::copy_from_slice(d)))
        .collect::<Vec<_>>();
    data.extend(members.abi_encode());
    json!([{"to":"0xcA11bde05977b3631167028862bE2a173976CA11","gas":format!("{gas:#x}"),"data":hex::encode_prefixed(data)},block])
}
fn canonical(block: Block) -> Value {
    json!({"blockHash":hex::encode_prefixed(block.hash),"requireCanonical":true})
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
    pub(crate) fn pinned(
        &mut self,
        calls: &[Call],
        limits: Limits,
        tip: Block,
    ) -> Result<Vec<Option<Vec<u8>>>> {
        self.members_at(calls, limits, &canonical(tip))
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
            let gas = u64::from(limits.gas.get())
                .checked_mul(calls.len() as u64)
                .ok_or(Invalid)?;
            let params = packed(calls, gas, block);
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
    #[cfg(feature = "live-store")]
    pub(crate) fn first_recheck(&self, limits: Limits) -> Option<u64> {
        self.expiry
            .front()
            .map(|(_, seen)| seen.saturating_add(limits.ttl_ms.get()).saturating_add(1))
    }

    /// Name each unknown emitter from the state of one canonical block: `at`, or
    /// the last head seen when a node no longer holds the state of `at`. Both
    /// getters are immutable, so a later block proves the same identity.
    /// Requests grow with distinct emitters only: one per `getters::per_request`
    /// for their fields and one Multicall per group for the listings, asked
    /// again at the head when a node could not answer.
    pub fn resolve(
        &mut self,
        unknown: &BTreeSet<Address>,
        sources: &mut Snapshot,
        limits: Limits,
        at: Block,
        now: u64,
    ) -> Result<Resolution> {
        while let Some(&(a, seen)) = self.expiry.front() {
            if now.checked_sub(seen).ok_or(Invalid)? <= limits.ttl_ms.get() {
                break;
            }
            self.rejected.remove(&a);
            self.expiry.pop_front();
        }
        let mut out = Resolution {
            unanswered: unknown
                .iter()
                .filter(|a| self.rejected.get(*a) == Some(&true))
                .copied()
                .collect(),
            ..Default::default()
        };
        let asked = unknown
            .iter()
            .filter(|a| !sources.contains_key(*a) && !self.rejected.contains_key(*a))
            .copied()
            .collect::<Vec<_>>();
        let factories = sources
            .iter()
            .filter_map(|(a, s)| Some((*a, s.strip_suffix("/factory")?.to_owned())))
            .collect::<BTreeMap<_, _>>();
        let head = self.last_head.filter(|h| h.height > at.height);
        for batch in asked.chunks(limits.batch.get()) {
            let mut verdicts = self.identify(batch, &factories, limits, at);
            if let Some(head) = head {
                let open = (0..batch.len())
                    .filter(|&i| matches!(verdicts[i], Verdict::Unresolved(_)))
                    .collect::<Vec<_>>();
                let again = open.iter().map(|&i| batch[i]).collect::<Vec<_>>();
                for (i, verdict) in open
                    .into_iter()
                    .zip(self.identify(&again, &factories, limits, head))
                {
                    verdicts[i] = verdict;
                }
            }
            for (&a, verdict) in batch.iter().zip(verdicts) {
                match verdict {
                    Verdict::Listed(identity) => {
                        sources.insert(a, format!("{}/pool", identity.pair));
                        out.found.insert(a, *identity);
                    }
                    Verdict::Unresolved(reason) => {
                        out.unresolved.insert(a, reason);
                    }
                    Verdict::Foreign | Verdict::Uncheckable | Verdict::Unanswered => {
                        let unanswered = matches!(verdict, Verdict::Unanswered);
                        if unanswered {
                            out.unanswered.insert(a);
                        }
                        self.rejected.insert(a, unanswered);
                        self.expiry.push_back((a, now));
                        if self.rejected.len() > limits.rejected.get()
                            && let Some((old, _)) = self.expiry.pop_front()
                        {
                            self.rejected.remove(&old);
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    fn identify(
        &mut self,
        batch: &[Address],
        factories: &BTreeMap<Address, String>,
        limits: Limits,
        at: Block,
    ) -> Vec<Verdict> {
        if factories.is_empty() {
            return batch.iter().map(|_| Verdict::Foreign).collect();
        }
        let block = canonical(at);
        let mut claims = Vec::with_capacity(batch.len());
        let mut size = getters::per_request(limits);
        size = self.group.map_or(size, |n| n.min(size));
        while claims.len() < batch.len() {
            let rest = &batch[claims.len()..];
            let pools = &rest[..rest.len().min(size.get())];
            match self.fields(pools, &block) {
                Ok(fields) => {
                    if size < getters::per_request(limits) {
                        self.group = Some(size);
                    }
                    claims.extend(fields.iter().map(|f| claim(f, factories)));
                }
                Err(TooLarge) if pools.len() > 1 => {
                    size = NonZeroUsize::new(pools.len().div_ceil(2)).unwrap_or(size);
                }
                Err(e) => {
                    // The node's failure. The rest would meet it too.
                    let reason = if e == TooLarge {
                        "pool did not answer"
                    } else {
                        "pool identity read failed"
                    };
                    claims.resize_with(batch.len(), || Err(Verdict::Unresolved(reason)));
                    break;
                }
            }
        }
        let listings = batch
            .iter()
            .zip(&claims)
            .filter_map(|(&a, c)| match c {
                Ok(key) => Some(key.listing(a)),
                Err(_) => None,
            })
            .collect::<Vec<_>>();
        let mut listed = self
            .pinned(&listings, limits, at)
            .map(words)
            .unwrap_or_else(|_| vec![None; listings.len()])
            .into_iter();
        batch
            .iter()
            .zip(claims)
            .map(|(&a, c)| match c {
                Err(verdict) => verdict,
                Ok(key) => match listed.next().flatten() {
                    None => Verdict::Unresolved("factory did not answer"),
                    Some(word) if word == key.expected(a) => key.identity(at),
                    Some(_) => Verdict::Foreign,
                },
            })
            .collect()
    }
}

/// A pool its factory lists back, read at block `at`.
#[derive(Clone, Debug)]
pub struct Identity {
    pub pair: String,
    pub factory: Address,
    pub info: Registration,
    pub at: Block,
}
/// What a set of unknown emitters is. An emitter in none of the three is not
/// followed: it is foreign, or its factory has no reverse listing to check.
#[derive(Default, Debug)]
pub struct Resolution {
    pub found: BTreeMap<Address, Identity>,
    /// The node gave no evidence. Nothing may be concluded from these.
    pub unresolved: BTreeMap<Address, &'static str>,
    /// The contract itself gave no usable answer, where a real pool always does.
    /// Skipped until the rejection expires, then asked again.
    pub unanswered: BTreeSet<Address>,
}
impl Identity {
    /// Every field its family is registered by was readable.
    pub fn complete(&self) -> bool {
        self.pair == "aerodrome/v2"
            || self.info.tick_spacing.is_some()
                && (!by_fee(&self.pair) || self.info.initial.fee_ppb.is_some())
    }
}
enum Verdict {
    Listed(Box<Identity>),
    Foreign,
    Uncheckable,
    Unanswered,
    Unresolved(&'static str),
}
/// What a pool says of itself, before its factory is asked.
struct Key {
    pair: String,
    factory: Address,
    tokens: [Hash; 2],
    /// The fee or the tick spacing, whichever the factory keys its pools by.
    tier: Option<Hash>,
    fee_ppb: Option<u32>,
    spacing: Option<i32>,
}
fn by_fee(pair: &str) -> bool {
    matches!(pair, "uniswap/v3" | "pancake/v3")
}
fn claim(
    words: &getters::Fields,
    factories: &BTreeMap<Address, String>,
) -> std::result::Result<Key, Verdict> {
    let Some(owner) = words[0] else {
        return Err(Verdict::Unanswered);
    };
    let Some((factory, pair)) = address(owner).and_then(|a| factories.get_key_value(&a)) else {
        return Err(Verdict::Foreign);
    };
    let tick = match pair.as_str() {
        "uniswap/v3" | "pancake/v3" | "aerodrome/slipstream" | "ramses/v3" => true,
        "aerodrome/v2" => match words[5] {
            None => return Err(Verdict::Unanswered),
            Some(word) if word == [0; 32] => false,
            Some(_) => return Err(Verdict::Uncheckable),
        },
        _ => return Err(Verdict::Uncheckable),
    };
    let (Some(x), Some(y)) = (words[1], words[2]) else {
        return Err(Verdict::Unanswered);
    };
    if address(x).is_none() || address(y).is_none() {
        return Err(Verdict::Foreign);
    }
    let mut key = Key {
        pair: pair.clone(),
        factory: *factory,
        tokens: [x, y],
        tier: None,
        fee_ppb: None,
        spacing: None,
    };
    if tick {
        let (Some(fee), Some(spacing)) = (words[3], words[4]) else {
            return Err(Verdict::Unanswered);
        };
        let tier = if by_fee(pair) { fee } else { spacing };
        let sign = if !by_fee(pair) && tier[29] & 128 != 0 {
            255
        } else {
            0
        };
        if tier[..29] != [sign; 29] {
            return Err(Verdict::Foreign);
        }
        key.tier = Some(tier);
        if by_fee(pair) {
            key.fee_ppb = u32::from_be_bytes([0, fee[29], fee[30], fee[31]]).checked_mul(1000);
        }
        key.spacing = (spacing[..29] == [0; 29])
            .then(|| i32::from_be_bytes([0, spacing[29], spacing[30], spacing[31]]))
            .filter(|n| (1..1 << 23).contains(n));
    }
    Ok(key)
}
impl Key {
    fn listing(&self, pool: Address) -> Call {
        let [x, y] = self.tokens;
        match self.tier {
            None => ask(self.factory, "isPool(address)", &[pool.into_word().0]),
            Some(tier) if by_fee(&self.pair) => ask(
                self.factory,
                "getPool(address,address,uint24)",
                &[x, y, tier],
            ),
            Some(tier) => ask(
                self.factory,
                "getPool(address,address,int24)",
                &[x, y, tier],
            ),
        }
    }
    fn expected(&self, pool: Address) -> Hash {
        if self.tier.is_some() {
            return pool.into_word().0;
        }
        let mut yes = [0; 32];
        yes[31] = 1;
        yes
    }
    fn identity(self, at: Block) -> Verdict {
        Verdict::Listed(Box::new(Identity {
            info: Registration {
                tokens: self
                    .tokens
                    .map(|t| Currency::Token(Address::from_slice(&t[12..]))),
                tick_spacing: self.spacing,
                hook: None,
                initial: Draft {
                    fee_ppb: self.fee_ppb,
                    ..Default::default()
                },
            },
            pair: self.pair,
            factory: self.factory,
            at,
        }))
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
    const PIN: Block = Block {
        height: 9,
        hash: [9; 32],
    };
    struct Replies(VecDeque<Value>);
    impl Endpoint for Replies {
        fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
            assert_eq!(method, "eth_call");
            assert_eq!(params[1], canonical(PIN));
            if params[0].get("to").is_some() {
                assert!(raw(&params[0]["data"])?.starts_with("82ad56cb"));
            }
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
    fn fields(words: &[Hash]) -> Value {
        let mut yes = [0; 32];
        yes[31] = 1;
        json!(hex::encode_prefixed(
            words
                .iter()
                .flat_map(|w| [yes, *w])
                .collect::<Vec<_>>()
                .concat()
        ))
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
            fields(&claim.repeat(2)),
            replies(&[word, word]),
            fields(&claim),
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
            .resolve(&candidates, &mut known, limits, PIN, now)
            .unwrap();
        assert_eq!(known[&pool], "uniswap/v3/pool");
        assert!(!known.contains_key(&fake));
    }
    source
        .resolve(&candidates, &mut known, limits, PIN, 6)
        .unwrap();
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
