use super::*;

const BEFORE: u64 = 149_476_678;
const END: u64 = 149_476_682;
const LEFT: (u64, u64) = (BEFORE + 1, BEFORE + 2);
const RIGHT: (u64, u64) = (BEFORE + 3, END);

fn reader(node: &Arc<Mutex<Node>>, width: u64) -> Source<Rpc> {
    let wire = service_fn(responder(node.clone()));
    let retry = RetryBackoffLayer::new(1, 1, 60).layer(wire);
    routed(RpcClient::new(retry, false), width)
}

fn pages(max: u64, empty: &[(u64, u64)]) -> Arc<Mutex<Node>> {
    let node = Node::new();
    {
        let mut n = node.lock().unwrap();
        n.head = BEFORE;
        n.range = max;
        n.refusal = (
            400,
            35,
            if max == 1 {
                "ranges over 1 blocks are not supported on free plan"
            } else {
                "ranges over 2 blocks are not supported on free plan"
            },
        );
        n.empty = empty.to_vec();
    }
    node
}

#[tokio::test]
async fn child_pages_have_the_same_evidence_as_direct_reads() {
    engine(|| {
        for (start, end, cap, empty) in [
            (BEFORE, END, 2, vec![RIGHT]),
            (BEFORE, END, 2, vec![LEFT]),
            (BEFORE, END, 2, vec![LEFT, RIGHT]),
            (BEFORE - 4, END, 2, vec![RIGHT]),
            (BEFORE - 4, END, 2, vec![LEFT]),
            (BEFORE - 3, END, 2, vec![(LEFT.1, RIGHT.0)]),
            (
                START,
                START + 4,
                1,
                vec![(FIRST, FIRST), (FIRST + 2, FIRST + 2)],
            ),
            (
                START,
                START + 4,
                1,
                (FIRST..=FIRST + 3).map(|n| (n, n)).collect(),
            ),
        ] {
            let run = |width| {
                let node = pages(cap, &empty);
                node.lock().unwrap().head = end;
                let mut source = reader(&node, width);
                let mut at = Block {
                    height: start,
                    hash: number(start),
                };
                let mut keys = vec![];
                while at.height < end {
                    let Read::Ready { tip, logs } = source.read(at, 0, 1).unwrap() else {
                        panic!("expected a complete range")
                    };
                    assert!(tip.height > at.height);
                    keys.extend(logs.iter().map(|l| (l.at.height, l.at.index)));
                    at = tip;
                }
                let n = node.lock().unwrap();
                (at, keys, n.rereads.clone())
            };
            let direct = run(cap);
            assert!(!direct.2.is_empty());
            assert_eq!(run(end - start), direct, "{start}..{end}, empty {empty:?}");
        }
    })
    .await;
}

#[tokio::test]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn direct_children() {
    persisted(2, false).await;
}

#[tokio::test]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn split_children() {
    persisted(4, false).await;
}

#[tokio::test]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn failed_reread_preserves_checkpoint() {
    persisted(4, true).await;
}

async fn persisted(width: u64, interrupt: bool) {
    let (db, mut settings) = database().await;
    settings.max_span = width.try_into().unwrap();
    let node = pages(2, &[RIGHT]);
    let mut live = reader(&node, width);
    let handle = Handle::current();
    engine(move || {
        handle.block_on(async {
            let mut work = db.acquire().await.unwrap();
            let lease = Lease { scope: "robinhood", holder: "pages" };
            let mut runner = Runner::start(&mut work, &mut live, &lease, &settings, || 1)
                .await.unwrap().unwrap();
            let checkpoint = || {
                sqlx::query_as::<_, (i64, Vec<u8>, i64, i64)>(
                    "SELECT cursor_block,cursor_hash::bytea,revision,latest_block
                     FROM network.checkpoints JOIN network.heads USING (chain_no) WHERE dataset='swaps'",
                ).fetch_one(&db)
            };
            node.lock().unwrap().head = END;
            if interrupt {
                let before = checkpoint().await.unwrap();
                node.lock().unwrap().fail_reread = true;
                assert!(runner.step(&mut work, &mut live, &settings, || 1).await.is_err());
                assert_eq!(checkpoint().await.unwrap(), before);
                assert_eq!(stored(&db).await, (BEFORE as i64, 0, 0));
                let mut n = node.lock().unwrap();
                assert_eq!(n.rereads, [n.hash(RIGHT.0)]);
                n.fail_reread = false;
                n.rereads.clear();
                n.asked.clear();
                live.reset();
            }
            let steps = (END - BEFORE) / width;
            for _ in 0..steps {
                let step = runner.step(&mut work, &mut live, &settings, || 1).await.unwrap();
                assert!(matches!(step, Step::Committed { .. }));
            }
            let keys = sqlx::query_as::<_, (i64, i32)>(
                "SELECT block_number,event_index FROM market.swaps ORDER BY block_number,event_index",
            ).fetch_all(&db).await.unwrap();
            assert_eq!(keys, [(149476680, 7), (149476680, 10), (149476681, 4)]);
            let recovered = sqlx::query_as::<_, (String, String, i32)>(
                "SELECT amount0::text,amount1::text,tick FROM market.swaps
                 WHERE block_number=149476681 AND event_index=4",
            ).fetch_one(&db).await.unwrap();
            assert_eq!(recovered, ("649564018015819008".into(), "-999671766".into(), -202932));
            assert_eq!(checkpoint().await.unwrap(), (END as i64, number(END).to_vec(), 2 + steps as i64, END as i64));
            let n = node.lock().unwrap();
            assert_eq!(n.rereads, [n.hash(RIGHT.0)]);
            assert_eq!(n.asked, if width == 2 { vec![2, 2] } else { vec![4, 2, 2] });
        });
    }).await;
}
