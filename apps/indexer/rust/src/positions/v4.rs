//! PositionManager is not enumerable. Transfer logs suggest ids, but only pinned ownerOf and
//! balanceOf can establish the set. Normally the ids already stored cover it and no logs are needed.
use super::*;
use alloy_primitives::keccak256;

struct Pool {
    id: Hash,
    tokens: [Address; 2],
    spacing: i32,
    fee: u32,
    hook: Address,
}

fn words<const N: usize>(data: &[u8]) -> Result<[Hash; N]> {
    data.as_chunks::<32>()
        .0
        .try_into()
        .ok()
        .filter(|_| data.len() == N * 32)
        .ok_or_else(|| Failure::Invalid.into())
}

fn info(data: &[u8]) -> Result<(Pool, [i32; 2])> {
    let [a, b, fee, spacing, hook, packed] = words::<6>(data)?;
    let id = keccak256(&data[..160]).0;
    let addr = |w| address(w).ok_or(Failure::Invalid);
    let tokens = [addr(a)?, addr(b)?];
    let fee = u32::try_from(U256::from_be_bytes(fee)).map_err(|_| Failure::Invalid)?;
    let spacing = i32::try_from(I256::from_be_bytes(spacing)).map_err(|_| Failure::Invalid)?;
    let tick = |i: usize| i32::from_be_bytes([packed[i], packed[i + 1], packed[i + 2], 0]) >> 8;
    let range = [tick(28), tick(25)];
    if tokens[0] >= tokens[1]
        || fee > 1_000_000 && fee != 0x800000
        || !(1..=32767).contains(&spacing)
        || id[..25] != packed[..25]
        || packed[31] > 1
        || range[0] >= range[1]
        || range
            .iter()
            .any(|t| t.unsigned_abs() > 887272 || t % spacing != 0)
    {
        return Err(Failure::Invalid.into());
    }
    Ok((
        Pool {
            id,
            tokens,
            spacing,
            fee,
            hook: addr(hook)?,
        },
        range,
    ))
}

fn owners<E: Endpoint>(
    page: &Page<'_>,
    source: &mut Source<E>,
    manager: &Manager,
    ids: &BTreeSet<Hash>,
) -> Result<BTreeMap<Hash, Option<Address>>> {
    let calls = ids
        .iter()
        .map(|id| ask(manager.address, "ownerOf(uint256)", &[*id]))
        .collect::<Vec<_>>();
    let answers = source.pinned(&calls, page.limits, page.tip)?;
    ids.iter()
        .copied()
        .zip(answers)
        .map(|(id, answer)| {
            let owner = if answer.is_some() {
                Some(
                    address(word(&answer)?)
                        .filter(|a| !a.is_zero())
                        .ok_or(Failure::Invalid)?,
                )
            } else {
                None
            };
            Ok((id, owner))
        })
        .collect()
}

fn discover<E: Endpoint>(
    page: &Page<'_>,
    source: &mut Source<E>,
    manager: &Manager,
    counts: &[Option<Vec<u8>>],
    stored: BTreeSet<Hash>,
    report: &mut Report,
) -> Result<BTreeMap<Hash, Option<Address>>> {
    let mut missing = BTreeMap::new();
    for (&wallet, count) in page.wallets.iter().zip(counts) {
        let n = usize::try_from(U256::from_be_bytes(word(count)?)).map_err(|_| Failure::Invalid)?;
        report.beyond = report
            .beyond
            .checked_add(n.saturating_sub(page.max.get()) as u64)
            .ok_or(Failure::Invalid)?;
        missing.insert(wallet, n.min(page.max.get()));
    }
    let mut known = owners(page, source, manager, &stored)?;
    for owner in known.values().flatten() {
        if let Some(n) = missing.get_mut(owner) {
            *n = n.saturating_sub(1);
        }
    }
    missing.retain(|_, n| *n > 0);
    // Newest half first. Never retry an oversized range at the same size.
    let mut ranges = vec![(0, page.tip.height)];
    while !missing.is_empty() {
        let (from, to) = ranges.pop().ok_or("incomplete position transfers")?;
        let ids = match source.incoming(manager.address, &missing, from, to) {
            Err(Failure::TooLarge) if from < to => {
                let mid = from.midpoint(to);
                ranges.extend([(from, mid), (mid + 1, to)]);
                continue;
            }
            result => result?,
        };
        let candidates = ids
            .into_iter()
            .filter(|id| !known.contains_key(id))
            .collect();
        for (id, owner) in owners(page, source, manager, &candidates)?
            .into_iter()
            .rev()
        {
            if let Some(owner) = owner
                && let Some(n) = missing.get_mut(&owner)
                && *n > 0
            {
                *n -= 1;
                known.insert(id, Some(owner));
            }
        }
        missing.retain(|_, n| *n > 0);
    }
    Ok(known)
}

pub(super) async fn read<E: Endpoint>(
    page: &Page<'_>,
    source: &mut Source<E>,
    manager: &Manager,
    view: Address,
    counts: &[Option<Vec<u8>>],
    report: &mut Report,
) -> Result<()> {
    let stored = stored(&mut *page.db.acquire().await?, manager, page.wallets).await?;
    let owned = discover(
        page,
        source,
        manager,
        counts,
        stored.into_iter().collect(),
        report,
    )?;
    if owned.is_empty() {
        return Ok(());
    }
    let calls = owned
        .keys()
        .flat_map(|id| {
            [
                "getPoolAndPositionInfo(uint256)",
                "getPositionLiquidity(uint256)",
                "getApproved(uint256)",
            ]
            .map(|name| ask(manager.address, name, &[*id]))
        })
        .collect::<Vec<_>>();
    let answers = source.pinned(&calls, page.limits, page.tip)?;
    let mut burned = vec![];
    let mut positions = vec![];
    let mut pools = BTreeMap::new();
    let mut calls = vec![];
    for ((id, owner), a) in owned.into_iter().zip(answers.chunks_exact(3)) {
        let data = a[0].as_deref().ok_or(Failure::Invalid)?;
        let liquidity =
            u128::try_from(U256::from_be_bytes(word(&a[1])?)).map_err(|_| Failure::Invalid)?;
        let Some(owner) = owner else {
            // Burn clears positionInfo. A reverted ownerOf alone is inconclusive.
            if data != [0; 192] || liquidity != 0 {
                return Err(Failure::Invalid.into());
            }
            burned.push(bytes(reference(&id)));
            continue;
        };
        let operator = address(word(&a[2])?).ok_or(Failure::Invalid)?;
        let (pool, range) = info(data)?;
        // Until reviewed, a hook may change amounts and needs simulation.
        if !pool.hook.is_zero() {
            report.refused += 1;
            continue;
        }
        let key = pool.id;
        pools.insert(key, pool);
        let [lo, hi] = range.map(|t| {
            I256::try_from(t)
                .map(|v| v.to_be_bytes())
                .map_err(|_| Failure::Invalid)
        });
        let (lo, hi) = (lo?, hi?);
        calls.push(ask(
            view,
            "getPositionInfo(bytes32,address,int24,int24,bytes32)",
            &[key, manager.address.into_word().0, lo, hi, id],
        ));
        calls.push(ask(
            view,
            "getFeeGrowthInside(bytes32,int24,int24)",
            &[key, lo, hi],
        ));
        positions.push((id, owner, operator, key, range, liquidity));
    }
    let answers = source.pinned(&calls, page.limits, page.tip)?;
    let mut rows = vec![];
    for ((id, owner, operator, key, range, liquidity), a) in
        positions.iter().zip(answers.chunks_exact(2))
    {
        let [l, g0, g1] = words::<3>(a[0].as_deref().ok_or(Failure::Invalid)?)?;
        if U256::from_be_bytes(l) != U256::from(*liquidity) {
            return Err(Failure::Invalid.into());
        }
        let int = |w: Hash| Int::from_bytes_be(Int::from(1).sign(), &w);
        let last = [g0, g1].map(int);
        let now = words::<2>(a[1].as_deref().ok_or(Failure::Invalid)?)?.map(int);
        let amounts =
            [0, 1].map(|i| v3::fees_since(&Int::from(*liquidity), &now[i], &last[i]).to_string());
        rows.push(
            json!({"id":bytes(reference(id)),"pool":bytes(key),"owner":bytes(owner.as_slice()),
            "operator":(!operator.is_zero()).then(||bytes(operator.as_slice())),
            "lower":range[0],"upper":range[1],"liquidity":liquidity.to_string(),
            "state":{"feeGrowthInside":last.each_ref().map(Int::to_string),
                "unclaimed":{"amounts":amounts,"at":page.time/1000}}}),
        );
    }
    let registrations = pools.values().map(|p| {
        let [a, b] = p.tokens;
        json!({"emitter":bytes(manager.factory.as_slice()),"pair":manager.pair,"pool_ref":bytes(&p.id),
            "t0":(!a.is_zero()).then(||bytes(a.as_slice())),"t1":bytes(b.as_slice()),"tick_spacing":p.spacing,
            "fee_ppb":(p.fee!=0x800000).then(||u64::from(p.fee)*1000),
            "height":page.tip.height,"hash":hex::encode_prefixed(page.tip.hash),"listed":true})
    }).collect();
    let mut tx = page.db.begin().await?;
    let refused = register_rows(&mut tx, page.chain, registrations).await?;
    report.refused += positions
        .iter()
        .filter(|p| refused.contains(p.3.as_slice()))
        .count() as u64;
    save(tx, page, manager, rows, burned, report).await
}

#[test]
fn packed_signed_ranges_match_their_full_pool_id() {
    for i in 1i32..=128 {
        let key = [small(0), small(2), small(0x800000), small(1), small(0)].concat();
        let mut packed = keccak256(&key).0;
        let lo = -(i * 6789i32);
        let hi = i * 231;
        packed[25..28].copy_from_slice(&hi.to_be_bytes()[1..]);
        packed[28..31].copy_from_slice(&lo.to_be_bytes()[1..]);
        packed[31] = 1;
        let mut data = [key, packed.to_vec()].concat();
        assert_eq!(info(&data).unwrap().1, [lo, hi]);
        data[159] ^= 1;
        assert!(info(&data).is_err());
        assert!(info(&data[..191]).is_err());
    }
}
