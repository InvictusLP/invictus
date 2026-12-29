#![cfg(feature = "dispatch-executable")]
use invictus_worker::intake::{
    DrainCancellation, Error, Intake,
    queue::{Failure, Request},
};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{net::Ipv4Addr, time::Duration};

#[tokio::test(flavor = "current_thread")]
#[ignore = "run through tests/queue.mjs on its own migrated Testcontainer"]
async fn redelivery_crash_lease_loss_provider_retry_and_shutdown() {
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).unwrap();
    let (db, port, nonce): (String, u16, String) = serde_json::from_str(&line).unwrap();
    assert!(
        db.starts_with("t_") && db.len() == 34 && db[2..].bytes().all(|c| c.is_ascii_hexdigit())
    );
    assert!(nonce.len() == 32 && nonce.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(port > 1024);
    let role = "queue_fixture_worker";
    let opts = PgConnectOptions::new_without_pgpass()
        .host("127.0.0.1")
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(port)
        .username(role)
        .database(&db)
        .password(&nonce)
        .ssl_mode(PgSslMode::Disable);
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(opts)
        .await
        .unwrap();
    let verified: bool = sqlx::query_scalar(
        "SELECT current_database()=$1 AND current_user=$2
         AND current_setting('invictus.test_instance',true)=$1 AND inet_server_port()=5432",
    )
    .bind(&db)
    .bind(role)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(verified);
    let queue = Intake::new(pool.clone(), &db, role, "worker").unwrap();
    let request = Request::tick("fx", "", 3600000, 3600000).unwrap();
    let (a, b) = tokio::join!(queue.enqueue(&request), queue.enqueue(&request));
    assert_ne!(a.unwrap(), b.unwrap());
    let stop = DrainCancellation::new();
    stop.request_stop();
    assert!(queue.claim("fx", 60000, &stop).await.unwrap().is_none());
    let running = DrainCancellation::new();
    let old = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    {
        let interrupted = queue.complete(&old, async |conn| {
            sqlx::query("INSERT INTO worker_job.effects VALUES ('fx')")
                .execute(conn)
                .await?;
            tx.send(()).map_err(|_| Error::Storage)?;
            std::future::pending::<Result<(), Error>>().await
        });
        tokio::select! {
            _ = interrupted => panic!("effect ended before crash"),
            signal = &mut rx => signal.unwrap()
        }
    }
    sqlx::query("UPDATE worker_job.jobs SET lease_until=clock_timestamp()")
        .execute(&pool)
        .await
        .unwrap();
    let current = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    assert!(queue.complete(&old, async |_| Ok(())).await.is_err());
    assert!(queue.fail(&old, Failure::Timeout).await.is_err());
    assert!(queue.renew(&old).await.is_err());
    queue.renew(&current).await.unwrap();
    let fresh: bool = sqlx::query_scalar("SELECT lease_until > clock_timestamp()+interval '55 seconds' FROM worker_job.jobs WHERE kind='fx'").fetch_one(&pool).await.unwrap();
    assert!(fresh);
    queue.fail(&current, Failure::Provider).await.unwrap();
    sqlx::query("UPDATE worker_job.jobs SET due_at=clock_timestamp()")
        .execute(&pool)
        .await
        .unwrap();
    let again = queue.claim("fx", 60000, &running).await.unwrap().unwrap();
    queue
        .complete(&again, async |conn| {
            sqlx::query("INSERT INTO worker_job.effects VALUES ('fx')")
                .execute(conn)
                .await?;
            running.request_stop();
            Ok(())
        })
        .await
        .unwrap();
    assert!(queue.complete(&again, async |_| Ok(())).await.is_err());
    assert!(!queue.enqueue(&request).await.unwrap());
    assert!(
        queue
            .claim("fx", 60000, &DrainCancellation::new())
            .await
            .unwrap()
            .is_none()
    );
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM worker_job.effects")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 1);
    sqlx::query(
        "UPDATE worker_job.jobs SET finished_at=now()-interval '48 hours' WHERE state='done'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let swept: i64 = sqlx::query_scalar("SELECT worker_job.sweep('fx',1)")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(swept, 1);
    assert!(!queue.enqueue(&request).await.unwrap());
    let next = Request::tick("fx", "", 7200000, 3600000).unwrap();
    assert!(queue.enqueue(&next).await.unwrap());
    sqlx::query("INSERT INTO worker_job.jobs(kind,key,payload,state,finished_at)
        SELECT 'pool-history',i::text,'{}','done',now()-interval '48 hours' FROM generate_series(1,1001) i")
        .execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO worker_job.jobs(kind,key,payload,state,finished_at,terminal_code)
        VALUES ('pool-history','inspect','{}','dead',now()-interval '48 hours','provider_failure')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let mut service = invictus_worker::intake::service::Service::new(
        "position-valuation,alert-range,alert-account,alert-digest,idempotency-purge,candle-repair",
    )
    .unwrap();
    for _ in 0..2 {
        service
            .pass(&queue, 1_800_000_000_000, &DrainCancellation::new())
            .await
            .unwrap();
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM worker_job.jobs WHERE state='done'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(n, 5);
    let history: Vec<String> =
        sqlx::query_scalar("SELECT key FROM worker_job.jobs WHERE kind='pool-history'")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(history, ["inspect"]);
    // One job that cannot run is recorded as failed. The roles after it still run.
    sqlx::query(
        "INSERT INTO worker_job.jobs(kind,key,payload) VALUES ('candle-repair','bad','{}')",
    )
    .execute(&pool)
    .await
    .unwrap();
    invictus_worker::intake::service::Service::new("candle-repair,alert-range")
        .unwrap()
        .pass(&queue, 1_800_000_060_000, &DrainCancellation::new())
        .await
        .unwrap();
    let states: Vec<(String, String)> = sqlx::query_as(
        "SELECT kind,state FROM worker_job.jobs WHERE key IN ('bad','1800000060000') ORDER BY kind",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        states,
        [("alert-range", "done"), ("candle-repair", "dead")].map(|(k, s)| (k.into(), s.into()))
    );
    use invictus_worker::intake::service::CacheRole;
    let mut cache = FakeCache::default();
    for _ in 0..2 {
        for role in [
            CacheRole::WarmUp,
            CacheRole::AttentionTrim,
            CacheRole::Discover,
        ] {
            role.pass(
                &queue,
                "local",
                1_800_000_000_000,
                &DrainCancellation::new(),
                &mut cache,
            )
            .await
            .unwrap();
        }
    }
    assert_eq!(cache.warm, 1);
    assert_eq!(cache.pages, 8);
    assert_eq!(cache.trims, 3);
    let history: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs WHERE kind='pool-history' AND state='queued'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(history, 1);
    verify_sanctions(&queue, &pool).await;
    verify_metadata(&queue, &pool).await;
    verify_fees(&queue, &pool).await;
    verify_fx(&queue, &pool).await;
    verify_refresh(&queue).await;
    verify_entropy(&queue, &pool).await;
    verify_risks(&queue, &pool).await;
    throughput(&queue, &pool).await;
    independent_roles(&queue, &pool).await;
    interrupted_history(&queue, &pool).await;
    pool.close().await;
}

async fn verify_fx(queue: &Intake, pool: &sqlx::PgPool) {
    use invictus_worker::intake::service::fx_pass;
    let stop = DrainCancellation::new();
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/fx.json")).unwrap();
    let mut calls = 0;
    // The crash test left one due FX job. Its exact decimal answer must survive an older observation.
    for (index, seconds) in [(0, 1793900000), (1, 1793899999)] {
        let mut bodies = cases[index]["bodies"].as_array().unwrap().iter();
        fx_pass(
            queue,
            7200000 + index as i64 * 3600000,
            &stop,
            || seconds,
            async |_| {
                calls += 1;
                bodies.next()?.as_str().map(str::to_owned)
            },
        )
        .await
        .unwrap();
    }
    assert_eq!(calls, 3);
    let rates: String = sqlx::query_scalar(
        "SELECT json_object_agg(currency,rate::text)::text FROM asset.fiat_rates",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&rates).unwrap(),
        cases[0]["rates"]
    );
}

async fn verify_fees(queue: &Intake, pool: &sqlx::PgPool) {
    let stop = DrainCancellation::new();
    let mut fees = invictus_worker::intake::service::PoolFees::default();
    let mut reads = 0;
    for ms in [0, 0, 10000, 20000, 3600000, 3610000] {
        fees.pass(queue, "eip155:8453", ms, &stop, async |calls| {
            reads += 1;
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].factory, [0xaa; 20]);
            assert_eq!(calls[0].data[67], 1);
            let mut word = [0; 32];
            word[31] = 30;
            Some(vec![Some(word)])
        })
        .await
        .unwrap();
    }
    assert_eq!(reads, 2);
    let row:(String,i64)=sqlx::query_as("SELECT fee_ppb::text,extract(epoch FROM observed_at)::bigint FROM market.pool_fees WHERE pool_id=2").fetch_one(pool).await.unwrap();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/fees.json")).unwrap();
    assert_eq!(row.0, fixture["fees"][1]["feePpb"]);
    assert_eq!(row.1, 3610);
}

async fn verify_metadata(queue: &Intake, pool: &sqlx::PgPool) {
    let stop = DrainCancellation::new();
    let other = Request::tick("token-metadata", "eip155:1", 0, 5000).unwrap();
    assert!(queue.enqueue(&other).await.unwrap());
    let mut tokens = invictus_worker::intake::service::TokenMetadata::default();
    // Kill the fence while a remote read is suspended. The heartbeat must cancel it
    // without advancing the cursor or persisting an unavailable token answer.
    let expired=tokio::time::timeout(Duration::from_secs(3),
        tokens.pass(queue,"eip155:8453",0,&stop,async |addresses|{
            assert_eq!(addresses,vec![[0x33;20]]);
            let changed=sqlx::query("UPDATE worker_job.jobs SET lease_until=clock_timestamp() WHERE kind='token-metadata' AND state='leased' AND key='eip155:8453:0'")
                .execute(pool).await.unwrap();
            assert_eq!(changed.rows_affected(),1);
            std::future::pending().await
        })
    ).await.unwrap();
    assert!(matches!(expired, Err(Error::ReceiptNotRecorded)));
    let mut calls = 0;
    // The first claim retires the expired single-attempt tick. The next tick retries the token.
    for _ in 0..3 {
        tokens
            .pass(queue, "eip155:8453", 5000, &stop, async |addresses| {
                calls += 1;
                assert_eq!(addresses, vec![[0x33; 20]]);
                let mut word = vec![0; 32];
                word[..4].copy_from_slice(b"WETH");
                let mut decimals = vec![0; 32];
                decimals[31] = 18;
                Some(vec![[None, Some(word), Some(decimals)]])
            })
            .await
            .unwrap();
    }
    assert_eq!(calls, 1);
    let facts: (String, i16) =
        sqlx::query_as("SELECT symbol,decimals::smallint FROM asset.tokens WHERE token_id=3")
            .fetch_one(pool)
            .await
            .unwrap();
    assert_eq!(facts, ("WETH".into(), 18));
    let pending:bool=sqlx::query_scalar("SELECT state='queued' AND attempts=0 FROM worker_job.jobs WHERE kind='token-metadata' AND key='eip155:1:0'").fetch_one(pool).await.unwrap();
    assert!(pending);
}

async fn verify_sanctions(queue: &Intake, pool: &sqlx::PgPool) {
    use invictus_worker::intake::sanctions::{COMMENTS, File, LIST};
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/sanctions.json")).unwrap();
    let mut requests = Vec::new();
    for _ in 0..2 {
        invictus_worker::intake::service::sanctions_pass(
            queue,
            1000,
            &DrainCancellation::new(),
            async |url| {
                requests.push(url);
                let case = &cases[0];
                Some(File {
                    body: case[if url == LIST { "csv" } else { "comments" }]
                        .as_str()?
                        .to_owned(),
                    publication: case["stamp"].as_str()?.to_owned(),
                })
            },
        )
        .await
        .unwrap();
    }
    assert_eq!(serde_json::json!(requests), cases[0]["urls"]);
    // A stale copy and a truncated response must both leave the last complete list alone.
    for (tick, index, observed, expected, stamp) in [
        (1, 0, 3000_i64, 0, 3000_i64),
        (2, 1, 2000, 0, 3000),
        (3, 10, 5000, 10, 5000),
        (4, 2, 6000, 10, 5000),
    ] {
        let request = Request::tick("sanctions", "", tick, 1).unwrap();
        assert!(queue.enqueue(&request).await.unwrap());
        let job = queue
            .claim("sanctions", 60000, &DrainCancellation::new())
            .await
            .unwrap()
            .unwrap();
        let case = &cases[index];
        let applied = queue
            .sanctions(
                &job,
                &serde_json::json!({"worker.lease":{"renew_ms":5000}}),
                observed,
                async |url| {
                    let field = match url {
                        LIST => "csv",
                        COMMENTS => "comments",
                        _ => return None,
                    };
                    Some(File {
                        body: case[field].as_str()?.to_owned(),
                        publication: case["stamp"].as_str()?.to_owned(),
                    })
                },
            )
            .await;
        if case["expected"].is_null() {
            assert!(matches!(applied, Err(Error::NotReady)));
        } else {
            assert_eq!(applied.unwrap(), index == expected);
        }
        let (rows, fresh): (String, bool) = sqlx::query_as(
            "SELECT json_agg(json_build_object('vm',vm,'address',encode(address,'hex'),
                'entry',list_entry) ORDER BY vm,address)::text,
                bool_and(extract(epoch FROM refreshed_at)*1000=$1::bigint)
             FROM compliance.sanctioned_addresses",
        )
        .bind(stamp)
        .fetch_one(pool)
        .await
        .unwrap();
        assert!(fresh);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&rows).unwrap(),
            cases[expected]["expected"]
        );
    }
}

#[derive(Default)]
struct FakeCache {
    warm: usize,
    pages: usize,
    trims: usize,
}
impl invictus_worker::intake::Cache for FakeCache {
    async fn command(&mut self, args: Vec<String>) -> Result<serde_json::Value, Error> {
        use serde_json::json;
        match args[0].as_str() {
            "GET" => Ok(json!(null)),
            "SET" => {
                if args[1].contains(":discover:") {
                    self.pages += 1;
                }
                Ok(json!("OK"))
            }
            "EVAL" => {
                assert_eq!(args[5], "ready");
                Ok(json!(1))
            }
            "ZRANGEBYSCORE" => Ok(json!(["1"])),
            "ZREMRANGEBYSCORE" => {
                self.trims += 1;
                Ok(json!(0))
            }
            _ => Err(Error::InvalidConfig),
        }
    }
    async fn pipeline(&mut self, calls: Vec<Vec<String>>) -> Result<Vec<serde_json::Value>, Error> {
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0][7], "0009007199254740993");
        self.warm += 1;
        Ok(vec![serde_json::json!(1)])
    }
}

struct RefreshCache {
    fixture: serde_json::Value,
    index: usize,
}
impl invictus_worker::intake::Cache for RefreshCache {
    async fn command(&mut self, args: Vec<String>) -> Result<serde_json::Value, Error> {
        let expected = &self.fixture["events"][self.index];
        let mut normalized = args;
        if normalized[0] == "EVAL" {
            normalized[1] = normalized[1].replace("\r\n", "\n");
        }
        assert_eq!(serde_json::json!(normalized), *expected);
        self.index += 1;
        Ok(match self.index {
            1 => self.fixture["due"].clone(),
            2 => serde_json::json!(1),
            3 => serde_json::json!(3),
            4 => serde_json::json!(0),
            _ => serde_json::json!([1, 1]),
        })
    }
    async fn pipeline(&mut self, calls: Vec<Vec<String>>) -> Result<Vec<serde_json::Value>, Error> {
        let mut replies = Vec::new();
        for args in calls {
            replies.push(self.command(args).await?)
        }
        Ok(replies)
    }
}
async fn verify_refresh(queue: &Intake) {
    use invictus_worker::intake::{refresh::Page, service::refresh_pass};
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/refresh.json")).unwrap();
    let mut cache = RefreshCache {
        fixture: fixture.clone(),
        index: 0,
    };
    let stop = DrainCancellation::new();
    for _ in 0..2 {
        refresh_pass(
            queue,
            "local",
            "eip155:8453",
            1000,
            &stop,
            &mut cache,
            async |calls, limits| {
                assert_eq!(limits.max_members, 200);
                assert_eq!(serde_json::json!(calls), fixture["requests"]);
                Some(Page {
                    block: 501,
                    answers: fixture["answers"]
                        .as_array()?
                        .iter()
                        .map(|s| alloy_primitives::hex::decode(s.as_str()?).ok())
                        .collect(),
                })
            },
        )
        .await
        .unwrap();
    }
    assert_eq!(cache.index, fixture["events"].as_array().unwrap().len());
}

async fn verify_entropy(queue: &Intake, pool: &sqlx::PgPool) {
    use invictus_worker::intake::{
        entropy::{Tick, Verifier},
        refresh::Page,
    };
    use serde_json::{Value, json};
    struct Live {
        fixture: Value,
        index: usize,
    }
    impl invictus_worker::intake::Cache for Live {
        async fn command(&mut self, mut args: Vec<String>) -> Result<Value, Error> {
            if args[0] == "EVAL" {
                args[1] = args[1].replace("\r\n", "\n");
            }

            assert_eq!(json!(args), self.fixture["events"][self.index]);
            self.index += 1;
            Ok(match self.index {
                1 => json!("501"),
                2 => json!(["1", "2"]),
                3 => json!([[null, "0", "320"]]),
                4 => self.fixture["second"].clone(),
                _ => json!(1),
            })
        }
        async fn pipeline(&mut self, calls: Vec<Vec<String>>) -> Result<Vec<Value>, Error> {
            assert_eq!(calls.len(), 1);
            Ok(vec![self.command(calls.into_iter().next().unwrap()).await?])
        }
    }
    let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/entropy.json")).unwrap();
    let refresh: Value = serde_json::from_str(include_str!("fixtures/refresh.json")).unwrap();
    let mut verifier = Verifier::default();
    for (i, case) in cases.iter().enumerate() {
        let mut cache = Live {
            fixture: case.clone(),
            index: 0,
        };
        let stop = DrainCancellation::new();
        let tick = Tick {
            env: "local",
            level: "warm",
            now_ms: 1000 + i as i64 * 300000,
            chains: &["eip155:8453"],
            stop: &stop,
        };
        verifier
            .pass(queue, tick, &mut cache, async |chain, calls, block| {
                assert_eq!(block, 501);
                assert_eq!(chain, "eip155:8453");
                assert_eq!(calls.len(), 2);
                Some(Page {
                    block,
                    answers: refresh["answers"]
                        .as_array()?
                        .iter()
                        .take(2)
                        .map(|s| alloy_primitives::hex::decode(s.as_str()?).ok())
                        .collect(),
                })
            })
            .await
            .unwrap();
        assert_eq!(cache.index, case["events"].as_array().unwrap().len());
    }
    let rows:String=sqlx::query_scalar("SELECT json_agg(json_build_object('check',json_build_object(
            'deployment_id',deployment_id,'name',name,'at_block',at_block::text,'checked',checked),
            'mismatches',(SELECT json_agg(json_build_object('subject',m.subject,'field',m.field,'stored',m.stored,'onchain',m.onchain) ORDER BY m.id)
             FROM system.check_mismatches m WHERE m.check_id=c.id)))::text FROM system.checks c WHERE name='pool_state'").fetch_one(pool).await.unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&rows).unwrap(),
        cases[0]["checks"]
    );
}

async fn verify_risks(queue: &Intake, pool: &sqlx::PgPool) {
    use invictus_providers::http::Response;
    use invictus_worker::intake::{Cache, risk::Pass};
    use serde_json::{Value, json};
    use std::sync::Arc;
    #[derive(Default)]
    struct Spend {
        cost: usize,
    }
    impl Cache for Spend {
        async fn command(&mut self, args: Vec<String>) -> Result<Value, Error> {
            assert_eq!(args[0], "EVAL");
            let days = args[2].parse::<usize>().unwrap();
            assert!(args[3].starts_with("local:budget:"));
            assert_eq!(args[days + 3], "900000");
            self.cost += args[days + 5].parse::<usize>().unwrap();
            Ok(json!(1))
        }
        async fn pipeline(&mut self, _: Vec<Vec<String>>) -> Result<Vec<Value>, Error> {
            panic!("unexpected pipeline")
        }
    }
    let fixture: Value = serde_json::from_str(include_str!("fixtures/risks.json")).unwrap();
    let clock = fixture["now"].as_i64().unwrap();
    let mut spend = Spend::default();
    let stop = DrainCancellation::new();
    let cases = fixture["cases"].as_array().unwrap();
    let blocked = cases
        .iter()
        .find(|c| {
            c["provider"] == "honeypot"
                && c["slug"] == "base"
                && c["rows"][0]["verdict"] == "blocked"
        })
        .unwrap();
    let locked = cases
        .iter()
        .find(|c| {
            c["provider"] == "geckoterminal"
                && c["pool"] == true
                && c["rows"][0]["lockedLiquidityPct"].is_string()
        })
        .unwrap();
    let outage = cases
        .iter()
        .find(|c| c["provider"] == "geckoterminal" && c["pool"] == true && c["status"] == 500)
        .unwrap();
    for (case, age) in [
        (blocked, 0),
        (blocked, 0),
        (locked, 0),
        (outage, 604_860_000),
    ] {
        let provider = case["provider"].as_str().unwrap();
        let pass = Pass {
            env: "local",
            stop: &stop,
            now: &|| clock + age,
        };
        pass.run_with(queue, provider, &mut spend, |request| {
            assert_eq!(request.max_bytes, 1 << 20);
            assert_eq!(request.content_types, ["application/json"]);
            assert!(request.url.starts_with("https://"));
            if provider == "geckoterminal" {
                assert!(request.url.contains("/pools/"));
            }
            let reply = Response {
                status: case["status"].as_u64().unwrap() as u16,
                last_modified: None,
                retry_after_s: None,
                body: case["body"].as_str().unwrap().as_bytes().to_vec(),
            };
            async move { Ok(Arc::new(reply)) }
        })
        .await
        .unwrap();
    }
    assert_eq!(spend.cost, 7);
    let tokens:Vec<(String,i32,i32)>=sqlx::query_as("SELECT verdict,buy_tax_bps::integer,sell_tax_bps::integer FROM asset.risks WHERE source='honeypot'").fetch_all(pool).await.unwrap();
    assert_eq!(tokens, vec![("blocked".into(), 2, 201); 3]);
    let pools:Vec<(String,i64,bool)>=sqlx::query_as("SELECT locked_liquidity_pct::text,(extract(epoch FROM observed_at)*1000)::bigint,findings @> '{\"transient\":true}' FROM market.pool_risks").fetch_all(pool).await.unwrap();
    assert_eq!(pools, vec![("42.12345678".into(), clock, true); 2]);
}

async fn throughput(queue: &Intake, pool: &sqlx::PgPool) {
    let mut service = invictus_worker::intake::service::Service::new("position-valuation").unwrap();
    let stop = DrainCancellation::new();
    let count = 16;
    let now = 1_900_000_020_000_i64;
    for i in (0..count).rev() {
        assert!(
            queue
                .enqueue(
                    &Request::tick("position-valuation", "", now - i * 60_000, 60_000).unwrap()
                )
                .await
                .unwrap()
        );
    }
    let start = std::time::Instant::now();
    for i in 0..count {
        let wait = service.pass(queue, now, &stop).await.unwrap();
        if i + 1 < count {
            assert!(
                wait.is_zero(),
                "a busy role must not wait for the next poll"
            );
        }
    }
    let elapsed = start.elapsed();
    let done: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs
         WHERE kind='position-valuation' AND key BETWEEN $1 AND $2 AND state='done'",
    )
    .bind((now - (count - 1) * 60_000).to_string())
    .bind(now.to_string())
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(done, count);
    println!(
        "{done} valuations in {elapsed:?}, {:.2} jobs/s",
        done as f64 / elapsed.as_secs_f64()
    );
}

fn history_request(byte: &str) -> Request {
    Request::pool(
        serde_json::json!({
            "chain":"eip155:8453", "protocol":"aerodrome", "variant":"v2", "deployment":"test",
            "poolKey":{"kind":"address","value":format!("0x{}",byte.repeat(20))}
        }),
        None,
    )
    .unwrap()
}

async fn independent_roles(queue: &Intake, pool: &sqlx::PgPool) {
    let stop = DrainCancellation::new();
    // Remove the earlier attention test's pending request without contacting a chain.
    let pending = queue
        .claim("pool-history", 15000, &stop)
        .await
        .unwrap()
        .unwrap();
    queue.complete(&pending, async |_| Ok(())).await.unwrap();
    for byte in ["88", "99", "aa", "bb"] {
        assert!(queue.enqueue(&history_request(byte)).await.unwrap());
    }
    let mut service =
        invictus_worker::intake::service::Service::new("pool-history,alert-account,alert-range")
            .unwrap();
    service.pass(queue, 1_900_000_020_000, &stop).await.unwrap();
    let first: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs a JOIN worker_job.jobs h
         ON h.kind='pool-history' AND h.key LIKE '%:test:%'
         WHERE a.kind IN ('alert-account','alert-range') AND a.key='1900000020000'
           AND a.state='done' AND h.state='done' AND a.finished_at<h.finished_at",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(
        first, 8,
        "both alert roles must finish before any of the four blocked history jobs"
    );
}

async fn interrupted_history(queue: &Intake, pool: &sqlx::PgPool) {
    let stop = DrainCancellation::new();
    let mut service = invictus_worker::intake::service::Service::new("pool-history").unwrap();
    assert!(queue.enqueue(&history_request("cc")).await.unwrap());
    let interrupt = async {
        loop {
            let claimed:bool=sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM worker_job.jobs WHERE kind='pool-history' AND state='leased')")
                .fetch_one(pool).await.unwrap();
            if claimed {
                stop.request_stop();
                break std::time::Instant::now();
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let drain = Duration::from_millis(1000);
    let (result, started) = tokio::join!(service.run(queue, &stop, drain), interrupt);
    result.unwrap();
    assert!(started.elapsed() < drain);
    let released: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM worker_job.jobs WHERE kind='pool-history' AND state='queued'
           AND lease_owner IS NULL AND attempts=0 AND fence=1",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    assert_eq!(released, 1);
}
