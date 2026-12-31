use super::*;
use alloy_primitives::{Address, B256, keccak256};
use std::cell::Cell;

const A: u8 = 4;
const B: u8 = 5;

#[derive(Clone, Copy)]
enum Act {
    Give(u8, u8),
    Add(u64),
    Remove(u64),
    Claim(u64),
}
use Act::*;
/// A manager with one position, 0x0123, that answers as the real contract does.
struct Chain {
    acts: Vec<(i64, Act)>,
    probes: Cell<usize>,
}
fn word(n: u64) -> Vec<u8> {
    [&[0; 24], &n.to_be_bytes()[..]].concat()
}
fn account(n: u8) -> Vec<u8> {
    [&[0; 12], &[n; 20][..]].concat()
}
fn text(word: &[u8]) -> String {
    hex::encode_prefixed(word)
}
impl Chain {
    fn new(acts: &[(i64, Act)]) -> Self {
        Self {
            acts: acts.to_vec(),
            probes: Cell::new(0),
        }
    }
    async fn state(&self, block: i64) -> Result<State, Error> {
        self.probes.set(self.probes.get() + 1);
        let (mut owner, mut liquidity, mut owed) = (0, 0, 0);
        for (_, act) in self.acts.iter().filter(|(n, _)| *n <= block) {
            match act {
                Give(_, to) => owner = *to,
                Add(n) => liquidity += n,
                Remove(n) => (liquidity, owed) = (liquidity - n, owed + n),
                Claim(n) => owed = owed.saturating_sub(*n),
            }
        }
        if owner == 0 {
            return state(None, None);
        }
        let mut words = vec![word(0); 12];
        words[7] = word(liquidity);
        words[10] = word(owed);
        state(Some(words.concat()), Some(account(owner)))
    }
    fn events(&self, block: i64) -> Vec<logs::Log> {
        let log = |idx, act: &Act, id: u64| {
            let topic = |name| logs::topic(&POSITION_MANAGER, name).unwrap();
            let amounts = |n: &u64| [word(*n), word(2 * n)].concat();
            let (topics, data) = match act {
                Give(from, to) => (
                    vec![
                        topic("Transfer"),
                        text(&account(*from)),
                        text(&account(*to)),
                    ],
                    vec![],
                ),
                Add(n) => (
                    vec![topic("IncreaseLiquidity")],
                    [word(*n), amounts(n)].concat(),
                ),
                Remove(n) => (
                    vec![topic("DecreaseLiquidity")],
                    [word(*n), amounts(n)].concat(),
                ),
                Claim(n) => (vec![topic("Collect")], [account(A), amounts(n)].concat()),
            };
            logs::Log {
                block,
                idx,
                hash: B256::ZERO,
                tx: B256::left_padding_from(&block.to_be_bytes()),
                at: Some(1_700_000_000 + block),
                topics: [topics, vec![text(&word(id))]].concat(),
                data: text(&data),
            }
        };
        // Another position's event shares every block.
        let mut out = vec![log(0, &Add(9), 7)];
        for (_, act) in self.acts.iter().filter(|(n, _)| *n == block) {
            out.push(log(out.len() as i32, act, 0x123));
        }
        out
    }
    async fn read(&self, due: &Due, end: i64, probes: usize) -> Result<History, Error> {
        let state = async |n| self.state(n).await;
        extend(due, end, probes, &state, async |n| {
            let mut own = own(self.events(n), "0123")?;
            // Both tokens have a feed: 3 and 2 dollars.
            for log in own.iter_mut().filter(|log| log.moves()) {
                log.rates = Some(ledger::Rates {
                    sqrt: "79228162514264337593543950336".into(),
                    usd: [3, 2].map(|usd| Some(format!("{usd}000000000000000000"))),
                });
            }
            // The owner paid 5 for a transaction that moved two positions, and the coin is 3 dollars.
            let receivers = self.acts.iter().filter(|(at, _)| *at <= n);
            let mut payer = receivers.filter_map(|(_, act)| match act {
                Give(_, to) => Some(*to),
                _ => None,
            });
            let receipt = logs::Receipt {
                payer: Address::repeat_byte(payer.next_back().unwrap()),
                fee: Some(U256::from(5)),
                topics: self.events(n).into_iter().map(|log| log.topics).collect(),
            };
            if let Some(log) = own.iter_mut().find(|log| log.moves()) {
                log.gas = share(&receipt, Some("3000000000000000000"), Some(0))?;
            }
            Ok(own)
        })
        .await
    }
}
fn due(through: i64, logs: &[ledger::Log]) -> Due {
    Due {
        position_id: 1,
        position_ref: "0123".into(),
        caip2: "eip155:8453".into(),
        contract: String::new(),
        pool: String::new(),
        v4: None,
        slugs: [None, None, None],
        decimals: [Some(18), Some(6), Some(18)],
        block_number: 1,
        revision: 1,
        through_block: through,
        logs: logs.to_vec(),
        attempts: 1,
        lease: String::new(),
    }
}
fn blocks(history: &History) -> Vec<i64> {
    history.logs.iter().map(|l| l.block).collect()
}

#[test]
fn state_is_known_or_the_read_failed() {
    for (call, signature) in STATE.iter().zip(["positions(uint256)", "ownerOf(uint256)"]) {
        assert_eq!(*call, text(&keccak256(signature)[..4]));
    }
    let position = vec![1; 384];
    assert_eq!(state(None, None), Ok(None));
    assert_eq!(state(Some(vec![]), Some(vec![])), Ok(None));
    let held = state(Some(position.clone()), Some(account(A))).unwrap();
    assert_eq!(owner(&held), hex::encode([A; 20]));
    // A nonce or an operator is no event of the ledger.
    let mut approved = position.clone();
    approved[..64].fill(9);
    assert_eq!(state(Some(approved), Some(account(A))), Ok(held));
    for bad in [
        (None, Some(account(A))),
        (Some(position.clone()), None),
        (Some(position[1..].to_vec()), Some(account(A))),
        (Some(position), Some(vec![1; 32])),
    ] {
        assert_eq!(state(bad.0, bad.1), Err(Error::NotReady));
    }
}

#[tokio::test(flavor = "current_thread")]
async fn every_event_is_found_from_the_state_alone() {
    let mut acts = vec![(20_000_000, Give(0, A)), (20_000_000, Add(50))];
    acts.extend([
        (20_000_001, Add(1)),
        (31_234_567, Remove(20)),
        (31_234_567, Claim(20)),
        (31_234_568, Give(A, B)),
        (40_000_000, Remove(31)),
        (45_000_000, Claim(31)),
        (45_000_001, Give(B, 0)),
    ]);
    let chain = Chain::new(&acts);
    let open = chain.read(&due(0, &[]), 45_000_000, 4000).await.unwrap();
    assert_eq!((open.complete, open.through), (true, 45_000_000));
    let whole = chain
        .read(&due(open.through, &open.logs), 50_000_000, 4000)
        .await
        .unwrap();
    assert!(whole.complete);
    assert_eq!(whole.through, 50_000_000);
    assert_eq!(blocks(&whole), acts.iter().map(|a| a.0).collect::<Vec<_>>());
    // Seven changed blocks among fifty million.
    assert!(chain.probes.get() < 7 * 27, "{}", chain.probes.get());

    // Stopping anywhere and going on reads the same history.
    for end in [20_000_000, 31_234_567] {
        let part = chain.read(&due(0, &[]), end, 4000).await.unwrap();
        let rest = chain
            .read(&due(part.through, &part.logs), 50_000_000, 4000)
            .await
            .unwrap();
        assert_eq!(json!(rest.logs), json!(whole.logs));
    }
    // The fewest probes a setting allows still finish a busy position, a part at a time.
    let acts: Vec<_> = [(1_000_000, Give(0, A))]
        .into_iter()
        .chain((1..60).map(|n| (n * 1_000_000, Add(n as u64))))
        .collect();
    let busy = Chain::new(&acts);
    let mut part = busy.read(&due(0, &[]), 60_000_000, 200).await.unwrap();
    let mut passes = 1;
    while !part.complete {
        let next = due(part.through, &part.logs);
        part = busy.read(&next, 60_000_000, 200).await.unwrap();
        assert!(part.through > next.through_block);
        passes += 1;
    }
    assert!(passes > 1);
    assert_eq!(blocks(&part), acts.iter().map(|a| a.0).collect::<Vec<_>>());
    // Gone at both ends: refused, never taken for a position without events.
    let gone = chain.read(&due(0, &[]), 50_000_000, 4000).await;
    assert_eq!(gone.err(), Some(Error::NotReady));
    // Nothing new costs the two ends.
    chain.probes.set(0);
    let again = chain
        .read(&due(50_000_000, &whole.logs), 50_000_009, 4000)
        .await
        .unwrap();
    assert_eq!(
        (again.logs.len(), chain.probes.get()),
        (whole.logs.len(), 2)
    );
}

#[tokio::test(flavor = "current_thread")]
async fn found_blocks_equal_a_scan_of_every_block() {
    let mut seed = 7u64;
    let mut next = |n: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (seed >> 33) % n
    };
    for _ in 0..200 {
        let last = 1 + next(300) as i64;
        let mut at = 1 + next(last as u64) as i64;
        let mut acts = vec![(at, Give(0, A)), (at, Add(1))];
        for _ in 0..next(12) {
            at += next(20) as i64;
            acts.push((at, Add(1 + next(5))));
        }
        let chain = Chain::new(&acts);
        let mut naive = BTreeSet::new();
        for n in 1..=last {
            if chain.state(n).await != chain.state(n - 1).await {
                naive.insert(n);
            }
        }
        let read = async |n| chain.state(n).await;
        let probes = 1 + next(40) as usize;
        let found = changes(0, last, probes, &read).await.unwrap();
        naive.retain(|&n| n <= found.through);
        assert_eq!(found.blocks, naive);
        assert_eq!(changes(0, last, 9999, &read).await.unwrap().through, last);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_history_with_a_hole_is_refused() {
    let chain = Chain::new(&[(10, Give(0, A)), (10, Add(5)), (30, Give(A, B))]);
    let read = async |n| chain.state(n).await;
    let refused = async |events: &dyn Fn(i64) -> Vec<logs::Log>| {
        extend(&due(0, &[]), 40, 4000, &read, async |n| {
            own(events(n), "0123")
        })
        .await
        .err()
    };
    assert_eq!(refused(&|n| chain.events(n)).await, None);
    // The provider holds no log of a block that changed the position.
    let other = |n| chain.events(n).into_iter().take(1).collect();
    assert_eq!(refused(&other).await, Some(Error::NotReady));
    // It returned the block's events without the transfer that made the present owner.
    let wrong = |n| chain.events(if n == 30 { 10 } else { n });
    assert_eq!(refused(&wrong).await, Some(Error::NotReady));
    // An archive that cannot answer stops the read.
    let gone = async |n| {
        if n < 20 {
            Err(Error::NotReady)
        } else {
            chain.state(n).await
        }
    };
    let result = extend(&due(0, &[]), 40, 4000, &gone, async |n| {
        own(chain.events(n), "0123")
    })
    .await;
    assert_eq!(result.err(), Some(Error::NotReady));
    assert_eq!(
        chain.read(&due(41, &[]), 40, 4000).await.err(),
        Some(Error::NotReady)
    );
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "tests/histories.mjs runs this against an isolated migrated database"]
async fn followed_positions() {
    use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).unwrap();
    let (db, port, nonce): (String, u16, String) = serde_json::from_str(&line).unwrap();
    assert!(db.len() == 34 && db.starts_with("t_"));
    let role = "history_worker";
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(
            PgConnectOptions::new_without_pgpass()
                .host("127.0.0.1")
                .port(port)
                .username(role)
                .database(&db)
                .password(&nonce)
                .ssl_mode(PgSslMode::Disable),
        )
        .await
        .unwrap();
    let queue = Intake::new(pool.clone(), &db, role, "worker").unwrap();
    let settings = service::read_settings(&queue).await.unwrap();
    let cfg = &settings["worker.position_history"];
    let chains = ["eip155:8453"];
    let step = async |name: &str| {
        sqlx::query("SELECT public.fixture_step($1)")
            .bind(name)
            .execute(&pool)
            .await
            .unwrap();
    };
    let holdings = async || -> Vec<String> {
        sqlx::query_scalar(
            "SELECT concat_ws(' ',encode(w.address,'hex')=repeat('04',20),h.status,extract(epoch FROM h.opened_at)::bigint-1700000000,
               extract(epoch FROM h.closed_at)::bigint-1700000000,
               (SELECT string_agg(l.kind||l.amount::text,',' ORDER BY l.block_number,l.event_index,l.token_id,l.kind)
                FROM portfolio.ledger l WHERE l.holding_id=h.id),
               'in',coalesce(trim_scale(h.capital_usd)::text,'?'),'out',coalesce(trim_scale(h.exit_usd)::text,'?'),
               'fees',trim_scale(h.fees_usd),'pnl',coalesce(trim_scale(h.realized_usd)::text,'?'),
               'gas',trim_scale(h.gas_usd),'net',coalesce(trim_scale(h.net_usd)::text,'?'),h.partial)
             FROM portfolio.holdings h JOIN wallet.wallets w ON w.id=h.wallet_id ORDER BY h.opened_at",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    // Every chain's row; the one chain here has the same.
    let rollup = async || -> Vec<String> {
        sqlx::query_scalar(
            "WITH r AS (
               SELECT chain_no,day::text AS day,concat_ws(' ',closed,coalesce(trim_scale(realized_usd)::text,'?'),
                 trim_scale(profit_usd),trim_scale(loss_usd),trim_scale(fees_usd),trim_scale(volume_usd),partial) AS v
               FROM portfolio.days
               UNION ALL SELECT chain_no,'all',concat_ws(' ',closed,coalesce(trim_scale(realized_usd)::text,'?'),
                 trim_scale(capital_usd),trim_scale(fees_usd),trim_scale(volume_usd),partial) FROM portfolio.totals)
             SELECT a.day||' '||a.v FROM r a JOIN r b USING(day,v) WHERE a.chain_no IS NULL AND b.chain_no=1 ORDER BY 1",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    };
    let cursor = async || -> (i64, Option<i64>, i32, bool) {
        sqlx::query_as(
            "SELECT through_block,revision,attempts,due_at>now() FROM market.position_histories",
        )
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    let mut chain = Chain::new(&[(100, Give(0, A)), (100, Add(50))]);

    // A chain without an endpoint is left alone, and a failed read writes nothing but its retry.
    assert_eq!(
        one(&queue, cfg, &[], async |_| unreachable!()).await,
        Ok(false)
    );
    let failed = one(&queue, cfg, &chains, async |_| Err(Error::NotReady)).await;
    assert_eq!(failed, Err(Error::NotReady));
    assert_eq!(cursor().await, (0, None, 1, true));
    assert_eq!(
        one(&queue, cfg, &chains, async |_| unreachable!()).await,
        Ok(false)
    );
    assert!(holdings().await.is_empty());

    // The chain has not settled the position's block yet: not a failure. The wrapped coin is priced as its coin.
    step("due").await;
    let wait = one(&queue, cfg, &chains, async |due| {
        assert_eq!(
            due.slugs,
            [Some("eth".to_owned()), None, Some("eth".to_owned())]
        );
        assert_eq!(due.decimals, [Some(0), Some(0), Some(0)]);
        assert_eq!(due.pool, format!("{:0>40}", 1));
        Ok(None)
    });
    assert_eq!(wait.await, Ok(true));
    assert_eq!(cursor().await, (0, None, 0, true));

    macro_rules! read {
        ($end:expr,$probes:expr) => {{
            step("due").await;
            one(&queue, cfg, &chains, async |due| {
                chain.read(due, $end, $probes).await.map(Some)
            })
            .await
        }};
    }
    // Too few probes keep what they found and hold nothing back from the next pass.
    assert_eq!(read!(5000, 4), Ok(true));
    assert_eq!(cursor().await, (0, None, 0, false));
    assert_eq!(read!(5000, 4000), Ok(true));
    assert_eq!(cursor().await, (5000, Some(0), 0, true));
    // 50 units at 3 dollars and 100 at 2.
    let first = "t open 100 open50,open100,gas2 in 350 out 0 fees 0 pnl ? gas 6 net ? f";
    assert_eq!(holdings().await, [first]);
    // Nothing closed is a measured zero; the user's other position is not read yet, so it is not the whole of it.
    assert_eq!(rollup().await, ["all 0 0 0 0 0 t"]);
    step("only").await;
    assert_eq!(read!(6000, 4000), Ok(false));

    // The indexer saw the position change: only the new blocks are read, and a claim is what exceeds the principal.
    chain.acts.extend([
        (5100, Remove(20)),
        (5200, Claim(23)),
        (5300, Give(A, B)),
        (5400, Add(1)),
    ]);
    step("changed").await;
    chain.probes.set(0);
    assert_eq!(read!(6000, 4000), Ok(true));
    assert!(chain.probes.get() < 4 * 12, "{}", chain.probes.get());
    // What it was worth when it moved to the other wallet is not known, so neither is that result.
    let moved = "t closed 100 5300 open50,open100,gas2,gas2,claim-3,remove-20,claim-6,remove-40,gas2 in 350 out ? fees 21 pnl ? gas 18 net ? t";
    assert_eq!(
        holdings().await,
        [
            moved,
            "f open 5300 add1,add2,gas2 in ? out 0 fees 0 pnl ? gas 6 net ? t"
        ]
    );
    assert_eq!(rollup().await, ["2023-11-14 1 ? 21 t", "all 1 ? 350 21 t"]);
    assert_eq!(cursor().await, (6000, Some(1), 0, true));
    assert_eq!(read!(7000, 4000), Ok(false));

    // Emptied: closed though the NFT is still there, and not due again without an open holding.
    chain.acts.extend([(6100, Remove(31)), (6200, Claim(31))]);
    step("emptied").await;
    assert_eq!(read!(7000, 4000), Ok(true));
    let emptied = "f closed 5300 6200 add1,add2,gas2,gas2,remove-31,remove-62,gas2 in ? out 217 fees 0 pnl ? gas 18 net ? t";
    assert_eq!(holdings().await, [moved, emptied]);
    assert_eq!(read!(8000, 4000), Ok(false));

    // Filled again and emptied at a profit, then burned: a holding of its own with a whole result.
    chain.acts.extend([
        (8100, Add(10)),
        (8200, Remove(10)),
        (8300, Claim(12)),
        (8400, Give(B, 0)),
    ]);
    step("burned").await;
    assert_eq!(read!(9000, 4000), Ok(true));
    let again = "f closed 8100 8300 open10,open20,gas2,gas2,claim-2,remove-10,claim-4,remove-20,gas2 in 70 out 70 fees 14 pnl 14 gas 18 net -4 f";
    assert_eq!(holdings().await, [moved, emptied, again]);
    let days = ["2023-11-14 2 ? 21 t", "2023-11-15 1 14 14 0 14 140 f"];
    assert_eq!(rollup().await, [days[0], days[1], "all 3 ? 35 t"]);
    assert_eq!(read!(9900, 4000), Ok(false));
}
