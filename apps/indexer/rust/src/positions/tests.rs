use super::*;
use alloy_primitives::{Bytes, keccak256};
use alloy_sol_types::SolValue;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

const MANAGER: Address = Address::repeat_byte(0xc3);
const FACTORY: Address = Address::repeat_byte(0x1f);

#[derive(Clone)]
struct Nft {
    owner: Address,
    fee: u32,
    range: [i32; 2],
    liquidity: u128,
}
/// A chain whose manager, factory and pools answer as the real contracts do. A burned NFT reverts.
struct Chain {
    manager: Address,
    factory: Address,
    height: u64,
    nfts: BTreeMap<u64, Nft>,
    requests: usize,
    view: Option<Address>,
}
fn tokens() -> [Address; 2] {
    [2, 3].map(Address::repeat_byte)
}
fn pool(fee: u32) -> Address {
    Address::left_padding_from(&(0xaa_0000 + fee).to_be_bytes())
}
fn signed(n: i32) -> Hash {
    I256::try_from(n).unwrap().to_be_bytes()
}
fn nft(n: &Nft) -> Vec<u8> {
    [
        small(0),
        Address::ZERO.into_word().0,
        tokens()[0].into_word().0,
        tokens()[1].into_word().0,
        small(n.fee as usize),
        signed(n.range[0]),
        signed(n.range[1]),
        U256::from(n.liquidity).to_be_bytes(),
        U256::MAX.to_be_bytes(),
        small(5),
        small(6),
        small(7),
    ]
    .concat()
}
impl Chain {
    fn answer(&self, to: Address, data: &[u8]) -> Option<Vec<u8>> {
        let is = |signature: &str| data[..4] == keccak256(signature)[..4];
        let at = |i: usize| <Hash>::try_from(&data[4 + i * 32..][..32]).unwrap();
        let number = |i: usize| U256::from_be_bytes(at(i)).to::<u64>();
        let of = |wallet: Hash| {
            self.nfts
                .iter()
                .filter(move |(_, n)| n.owner.into_word().0 == wallet)
                .map(|(id, _)| *id as usize)
        };
        if let Some(view) = self.view {
            let key = [
                small(0),
                tokens()[1].into_word().0,
                small(500),
                small(60),
                small(usize::from(self.nfts.contains_key(&2))),
            ];
            let id = keccak256(key.concat()).0;
            if to == view {
                assert_eq!(at(0), id);
                if is("getPositionInfo(bytes32,address,int24,int24,bytes32)") {
                    assert_eq!(at(1), self.manager.into_word().0);
                    assert_eq!([at(2), at(3), at(4)], [signed(-120), signed(60), small(1)]);
                    return Some([small(10), U256::MAX.to_be_bytes(), small(5)].concat());
                }
                assert!(is("getFeeGrowthInside(bytes32,int24,int24)"));
                return Some(
                    [
                        (U256::ONE.wrapping_shl(129) - U256::ONE).to_be_bytes(),
                        small(5),
                    ]
                    .concat(),
                );
            }
            assert_eq!(to, self.manager);
            if is("getPoolAndPositionInfo(uint256)") {
                let mut packed = id;
                packed[25..28].copy_from_slice(&signed(60)[29..]);
                packed[28..31].copy_from_slice(&signed(-120)[29..]);
                packed[31] = 0;
                return Some([key.concat(), packed.to_vec()].concat());
            }
            if is("getPositionLiquidity(uint256)") {
                return Some(small(10).to_vec());
            }
            if is("getApproved(uint256)") {
                return Some(small(0).to_vec());
            }
        }
        let word = if to == self.factory && is("getPool(address,address,int24)") {
            assert_eq!(number(2), 60);
            pool(60).into_word().0
        } else if to == self.factory && is("getPool(address,address,uint24)") {
            assert_eq!([at(0), at(1)], tokens().map(|t| t.into_word().0));
            pool(number(2) as u32).into_word().0
        } else if to == self.factory && is("feeAmountTickSpacing(uint24)") {
            small(60)
        } else if to != self.manager {
            assert!([60, 500, 2500, 3000].map(pool).contains(&to));
            // Both ends were set below the first growth, so all of it is inside.
            let words: &[Hash] = if is("slot0()") {
                &[
                    small(1),
                    signed(-1),
                    small(0),
                    small(0),
                    small(0),
                    small(0),
                    small(1),
                ]
            } else if is("ticks(int24)") {
                assert!([signed(-120), signed(60)].contains(&at(0)));
                if to == pool(60) {
                    // Staked liquidity net is a signed integer, not fee growth outside.
                    let mut words = [small(0); 10];
                    if at(0) == signed(-120) {
                        words[2] = signed(-1);
                    }
                    return Some(words.concat());
                }
                &[small(0); 8]
            } else if is("feeGrowthGlobal0X128()") {
                // The checkpoint is one before the counter wraps.
                &[(U256::ONE.wrapping_shl(129) - U256::ONE).to_be_bytes::<32>()]
            } else {
                assert!(is("feeGrowthGlobal1X128()"));
                &[(U256::from(self.height).wrapping_shl(128) + U256::from(5)).to_be_bytes::<32>()]
            };
            return Some(words.concat());
        } else if is("balanceOf(address)") {
            small(of(at(0)).count())
        } else if is("tokenOfOwnerByIndex(address,uint256)") {
            small(of(at(0)).nth(number(1) as usize)?)
        } else if is("ownerOf(uint256)") {
            self.nfts.get(&number(0))?.owner.into_word().0
        } else {
            assert!(is("positions(uint256)"));
            return Some(nft(self.nfts.get(&number(0))?));
        };
        Some(word.to_vec())
    }
}
impl Endpoint for &mut Chain {
    fn call(&mut self, method: &str, params: &Value) -> std::result::Result<Value, Failure> {
        self.requests += 1;
        let hash = hex::encode_prefixed([self.height as u8; 32]);
        if method == "eth_getBlockByNumber" {
            assert_eq!(params[0], "latest");
            return Ok(
                json!({"number":format!("{:#x}",self.height),"hash":hash,"parentHash":hash,
                "timestamp":format!("{:#x}",1_700_000_000+self.height),"logsBloom":hex::encode_prefixed([0;256])}),
            );
        }
        if method == "eth_getLogs" {
            assert_eq!(params[0]["address"], hex::encode_prefixed(self.manager));
            let (&token, nft) = self.nfts.first_key_value().unwrap();
            let owner = hex::encode_prefixed(nft.owner.into_word());
            assert_eq!(params[0]["topics"][2][0], owner);
            let topic = hex::encode_prefixed(keccak256("Transfer(address,address,uint256)"));
            return Ok(
                json!([{"address":hex::encode_prefixed(self.manager),"topics":[topic,hex::encode_prefixed(small(0)),owner,
                hex::encode_prefixed(small(token as usize))],"data":"0x","blockNumber":"0x1"}]),
            );
        }
        assert_eq!(method, "eth_call");
        assert_eq!(params[1], json!({"blockHash":hash,"requireCanonical":true}));
        let data = hex::decode(params[0]["data"].as_str().unwrap()).unwrap();
        let answers = Vec::<(Address, bool, Bytes)>::abi_decode_validate(&data[4..])
            .unwrap()
            .iter()
            .map(|(to, _, data)| {
                let answer = self.answer(*to, data);
                (answer.is_some(), Bytes::from(answer.unwrap_or_default()))
            })
            .collect::<Vec<_>>();
        Ok(json!(hex::encode_prefixed(answers.abi_encode())))
    }
}
fn limits() -> Limits {
    Limits {
        members: 3.try_into().unwrap(),
        gas: 500_000.try_into().unwrap(),
        batch: 1.try_into().unwrap(),
        rejected: 1.try_into().unwrap(),
        ttl_ms: 1.try_into().unwrap(),
    }
}
fn source(chain: &mut Chain) -> Source<&mut Chain> {
    Source::new(vec![chain], [[0; 32]].into(), 1, NonZeroUsize::MIN).unwrap()
}

#[test]
fn a_position_is_twelve_bounded_words() {
    let sample = Nft {
        owner: MANAGER,
        fee: 3000,
        range: [-887_220, 60],
        liquidity: u128::MAX,
    };
    let data = nft(&sample);
    let p = decode(&data).unwrap();
    assert_eq!(p.range, sample.range);
    assert_eq!(p.key, (tokens()[0], tokens()[1], 3000));
    assert_eq!(p.liquidity, U256::from(u128::MAX));
    assert_eq!(
        (p.growth, p.owed),
        ([U256::MAX, U256::from(5)], [U256::from(6), U256::from(7)])
    );
    assert_eq!(decode(&data[..383]), None);
    assert_eq!(decode(&[data.as_slice(), &[0; 32]].concat()), None);
    for (word, bad) in [
        (2, [1; 32]),
        (4, small(1 << 24)),
        (5, signed(61)),
        (6, signed(887_273)),
        (7, U256::MAX.to_be_bytes()),
        (10, U256::MAX.to_be_bytes()),
    ] {
        let mut damaged = data.clone();
        damaged[word * 32..][..32].copy_from_slice(&bad);
        assert_eq!(decode(&damaged), None, "word {word}");
    }
    assert_eq!(reference(&small(0)), [0]);
    assert_eq!(reference(&small(0x1234)), [0x12, 0x34]);
}

#[test]
fn the_newest_positions_are_read_when_a_wallet_holds_too_many() {
    let owner = Address::repeat_byte(9);
    let held_by = |owner| Nft {
        owner,
        fee: 500,
        range: [0, 10],
        liquidity: 1,
    };
    let mut chain = Chain {
        manager: MANAGER,
        factory: FACTORY,
        height: 7,
        nfts: (1..=5).map(|id| (id, held_by(owner))).collect(),
        requests: 0,
        view: None,
    };
    let manager = Manager {
        pair: "uniswap/v3".into(),
        deployment: 1,
        view: None,
        address: MANAGER,
        factory: FACTORY,
    };
    let mut source = source(&mut chain);
    let tip = source.head().unwrap();
    let mut report = Report::default();
    let ids = held(
        &mut source,
        &manager,
        [owner, Address::repeat_byte(8)]
            .iter()
            .zip(&[Some(small(5).to_vec()), Some(small(0).to_vec())]),
        limits(),
        2.try_into().unwrap(),
        tip,
        &mut report,
    )
    .unwrap();
    assert_eq!(ids, [4, 5].map(small).into());
    assert_eq!(report.beyond, 3);
}

#[test]
fn only_slipstream_skips_staked_liquidity_in_tick_growth() {
    for pair in [
        "uniswap/v3",
        "pancake/v3",
        "aerodrome/slipstream",
        "velodrome/slipstream",
    ] {
        let manager = Manager {
            pair: pair.into(),
            deployment: 1,
            view: None,
            address: MANAGER,
            factory: FACTORY,
        };
        let mut chain = Chain {
            manager: MANAGER,
            factory: FACTORY,
            height: 7,
            nfts: BTreeMap::new(),
            requests: 0,
            view: None,
        };
        let mut source = source(&mut chain);
        let tip = source.head().unwrap();
        let key = if pair.ends_with("/slipstream") {
            60
        } else {
            500
        };
        let mut positions = vec![];
        let id = small(1);
        for liquidity in [0, 1, 10, u128::MAX] {
            let n = Nft {
                owner: MANAGER,
                fee: key,
                range: [-120, 60],
                liquidity,
            };
            positions.push((&id, decode(&nft(&n)).unwrap(), n.owner));
        }
        let pools = pools(
            &mut source,
            &manager,
            [positions[0].1.key].into(),
            limits(),
            tip,
        )
        .unwrap();
        let fees = unclaimed(&mut source, &manager, &positions, &pools, limits(), tip).unwrap();
        for (amounts, (_, p, _)) in fees.iter().zip(positions) {
            let l = Int::from(p.liquidity.to::<u128>());
            assert_eq!(*amounts, [&l * 2 + 6, &l * 7 + 7]);
        }
    }
}

/// The registry comes from the seed command and the followed wallet from the test's owner. Nothing else is stored.
#[tokio::test]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn followed_wallets_from_an_empty_database() {
    let config = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<PgConnectOptions>()
        .unwrap();
    assert!(matches!(config.get_host(), "localhost" | "127.0.0.1"));
    assert!(config.get_database().unwrap().starts_with("t_"));
    let db = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(config.options([("role", "indexer")]))
        .await
        .unwrap();
    let (no, role): (i16, String) = sqlx::query_as(
        "SELECT chain_no,current_user::text FROM network.chains WHERE caip2='eip155:8453'",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(role, "indexer");
    let mut conn = db.acquire().await.unwrap();
    let managers = managers(&mut conn, no).await.unwrap();
    let [aero, pancake, manager, fourth] = &managers[..] else {
        panic!("expected four Base managers")
    };
    assert_eq!(aero.pair, "aerodrome/slipstream");
    assert_eq!(pancake.pair, "pancake/v3");
    assert!(fourth.view.is_some());
    let wallets = tracked(&mut conn)
        .await
        .unwrap()
        .into_iter()
        .collect::<Vec<_>>();
    drop(conn);
    let [wallet] = wallets[..] else {
        panic!("expected one followed wallet")
    };
    let other = Address::repeat_byte(0x77);
    let nft = |fee, liquidity| Nft {
        owner: wallet,
        fee,
        range: [-120, 60],
        liquidity,
    };
    let mut chain = Chain {
        manager: manager.address,
        factory: manager.factory,
        height: 10,
        nfts: [(1, nft(3000, 50)), (300, nft(3000, 0)), (301, nft(500, 9))].into(),
        requests: 0,
        view: None,
    };
    let rows = async || -> Vec<String> {
        sqlx::query_scalar(
            "SELECT concat_ws(' ',encode(p.position_ref,'hex'),encode(p.owner,'hex')=repeat('77',20),
               pool.fee_ppb,pool.status,p.range_lower,p.range_upper,p.liquidity,p.status,p.block_number,
               p.state->'tokensOwed'->>1,p.revision,
               p.state#>>'{unclaimed,amounts,0}',p.state#>>'{unclaimed,amounts,1}',(p.state#>>'{unclaimed,at}')::bigint-1700000000)
             FROM market.positions p JOIN market.pools pool USING(pool_id) ORDER BY p.position_ref",
        )
        .fetch_all(&db)
        .await
        .unwrap()
    };
    macro_rules! pass {
        () => {
            read(
                &db,
                &mut source(&mut chain),
                no,
                std::slice::from_ref(manager),
                &wallets,
                limits(),
                9.try_into().unwrap(),
            )
            .await
            .unwrap()
        };
    }
    assert_eq!(pass!().written, 3);
    assert_eq!(
        rows().await,
        [
            "01 f 3000000 verified -120 60 50 open 10 7 0 106 507 10",
            "012c f 3000000 verified -120 60 0 open 10 7 0 6 7 10",
            "012d f 500000 verified -120 60 9 open 10 7 0 24 97 10",
        ]
    );
    // One header, then one balance, three ids, six state words, four factory answers and
    // ten of the two pools that hold liquidity, three calls at a time.
    assert_eq!(chain.requests, 1 + 1 + 1 + 2 + 2 + 4);

    // The same block, or an older one, changes nothing.
    assert_eq!(pass!(), Report::default());
    chain.height = 9;
    chain.nfts.get_mut(&1).unwrap().liquidity = 1;
    assert_eq!(pass!(), Report::default());

    // Liquidity moved, one NFT was given away and one burned.
    chain.height = 12;
    chain.nfts.get_mut(&1).unwrap().liquidity = 70;
    chain.nfts.get_mut(&301).unwrap().owner = other;
    chain.nfts.remove(&300);
    let report = pass!();
    assert_eq!((report.written, report.burned), (2, 1));
    assert_eq!(
        rows().await,
        [
            "01 f 3000000 verified -120 60 70 open 12 7 1 146 847 12",
            "012c f 3000000 verified -120 60 0 closed 12 7 1 6 7 10",
            "012d t 500000 verified -120 60 9 open 12 7 1 24 115 12",
        ]
    );
    // A later read of the same position moves its block and its fees, and not its revision.
    chain.height = 13;
    assert_eq!(pass!().written, 1);
    assert_eq!(
        rows().await[0],
        "01 f 3000000 verified -120 60 70 open 13 7 1 146 917 13"
    );

    // The very same NFT id on two more managers must not overwrite the original.
    for (m, key) in [(aero, 60), (pancake, 2500)] {
        chain.manager = m.address;
        chain.factory = m.factory;
        chain.nfts = [(1, nft(key, 10))].into();
        let report = read(
            &db,
            &mut source(&mut chain),
            no,
            std::slice::from_ref(m),
            &wallets,
            limits(),
            NonZeroUsize::MIN,
        )
        .await
        .unwrap();
        assert_eq!(report.written, 1);
    }
    let pools: Vec<(String, Option<i64>, i32, String)> = sqlx::query_as(
        "SELECT d.slug,pl.fee_ppb::bigint,pl.tick_spacing::integer,p.state#>>'{unclaimed,amounts,0}'
         FROM market.positions p JOIN market.pools pl USING(pool_id) JOIN dex.deployments d USING(deployment_id)
         WHERE p.position_ref=decode('01','hex') ORDER BY d.slug")
        .fetch_all(&db).await.unwrap();
    assert_eq!(
        pools,
        [
            ("aerodrome-slipstream".into(), None, 60, "26".into()),
            ("pancake-v3".into(), Some(2500000), 60, "26".into()),
            ("uniswap-v3".into(), Some(3000000), 60, "146".into()),
        ]
    );

    chain.manager = fourth.address;
    chain.view = fourth.view;
    chain.nfts = [(2, nft(60, 10))].into();
    let refused = read(
        &db,
        &mut source(&mut chain),
        no,
        std::slice::from_ref(fourth),
        &wallets,
        limits(),
        NonZeroUsize::MIN,
    )
    .await
    .unwrap();
    assert_eq!((refused.written, refused.refused), (0, 1));
    chain.nfts = [(1, nft(60, 10))].into();
    let report = read(
        &db,
        &mut source(&mut chain),
        no,
        std::slice::from_ref(fourth),
        &wallets,
        limits(),
        NonZeroUsize::MIN,
    )
    .await
    .unwrap();
    assert_eq!(report.written, 1);
    let v4:(i32,String,String)=sqlx::query_as("SELECT octet_length(pool.pool_ref),a.standard,
        p.state#>>'{unclaimed,amounts,0}' FROM market.positions p JOIN market.pools pool USING(pool_id)
        JOIN asset.tokens a ON a.token_id=pool.token0_id WHERE pool.deployment_id=$1")
        .bind(fourth.deployment).fetch_one(&db).await.unwrap();
    assert_eq!(v4, (32, "native".into(), "20".into()));
}
