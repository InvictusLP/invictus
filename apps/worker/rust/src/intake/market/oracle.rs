//! One verified Multicall page per feed chain. A missing round never extends the old one.
use crate::intake::*;
use invictus_protocols::Int;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Feed {
    slug: String,
    address: String,
    chain: String,
    heartbeat: i64,
    decimals: u8,
}

/// A token's dollar price at a past time, from its feed's state then, in units of 10^-18. None where the feed had no fresh
/// answer. `Err` when no configured chain can say.
pub(in crate::intake) struct Feeds(Vec<Feed>);
impl Feeds {
    pub fn new() -> Result<Self, Error> {
        serde_json::from_str(include_str!("feeds.json"))
            .map(Self)
            .map_err(|_| Error::InvalidConfig)
    }
    /// The feed's chain and address.
    pub fn of(&self, slug: &str) -> Option<(&str, &str)> {
        let feed = self.0.iter().find(|f| f.slug == slug)?;
        Some((&feed.chain, &feed.address))
    }
    pub fn units(&self, slug: &str, round: Option<Vec<u8>>, at: i64) -> Option<String> {
        let feed = self.0.iter().find(|f| f.slug == slug)?;
        let row = observation(feed, &round?, at)?;
        let zeros = usize::from(18u8.checked_sub(feed.decimals)?);
        Some(format!("{}{}", row["units"].as_str()?, "0".repeat(zeros)))
    }
}
/// `latestRoundData()`.
pub(in crate::intake) const ROUND: &str = "0xfeaf968c";

fn observation(feed: &Feed, data: &[u8], now: i64) -> Option<Value> {
    if data.len() != 160
        || data[..22].iter().any(|&v| v != 0)
        || data[128..150].iter().any(|&v| v != 0)
        || data[..32].iter().all(|&v| v == 0)
        || data[128..] < data[..32]
        || data[96..120].iter().any(|&v| v != 0)
    {
        return None;
    }
    let at = i64::from_be_bytes(data[120..128].try_into().ok()?);
    let answer = Int::from_signed_bytes_be(&data[32..64]);
    if answer <= Int::ZERO || at <= 0 || at > now || now - at >= feed.heartbeat {
        return None;
    }
    Some(
        json!({"slug":feed.slug,"units":answer.to_string(),"decimals":feed.decimals,"at":at,"expires":at.checked_add(feed.heartbeat)?}),
    )
}

pub(in crate::intake) async fn read(
    queue: &Intake,
    http: &invictus_providers::http::Client,
    endpoints: &[multicall::Endpoint],
    settings: &Value,
    now: i64,
) -> Result<(), Error> {
    let feeds: Vec<Feed> =
        serde_json::from_str(include_str!("feeds.json")).map_err(|_| Error::InvalidConfig)?;
    let limits = refresh::Settings::parse(&settings["worker.refresh"])
        .ok_or(Error::InvalidConfig)?
        .multicall;
    let mut rows = vec![];
    for endpoint in endpoints {
        let selected: Vec<_> = feeds.iter().filter(|f| f.chain == endpoint.chain).collect();
        if selected.is_empty() {
            continue;
        }
        let calls = selected
            .iter()
            .flat_map(|f| {
                ["0x313ce567", ROUND].map(|selector| refresh::Member {
                    target: f.address.clone(),
                    call_data: selector.into(),
                })
            })
            .collect();
        let Some(result) = endpoint.read(http, calls, limits, None).await else {
            continue;
        };
        for (feed, answers) in selected.into_iter().zip(result.chunks_exact(2)) {
            let mut scale = [0; 32];
            scale[31] = feed.decimals;
            if answers[0].as_deref() == Some(&scale)
                && let Some(row) = answers[1]
                    .as_deref()
                    .and_then(|data| observation(feed, data, now))
            {
                rows.push(row);
            }
        }
    }
    store(queue, settings, now, rows).await
}

async fn store(queue: &Intake, settings: &Value, now: i64, rows: Vec<Value>) -> Result<(), Error> {
    let mut tx = queue.pool.begin().await?;
    set_transaction_limits(&mut tx).await?;
    queue.require_owner(&mut tx, true).await?;
    sqlx::query("INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
      SELECT t.token_id,to_timestamp(j.at),to_timestamp(j.expires),(j.units||'e-'||j.decimals)::numeric,'chainlink',0
      FROM jsonb_to_recordset($1::jsonb) j(slug text, units text, decimals int, at bigint,expires bigint)
      JOIN asset.groups g ON g.slug=j.slug JOIN asset.tokens t USING(group_id) JOIN asset.anchors a USING(token_id)
      WHERE t.issuance='canonical' ON CONFLICT DO NOTHING")
      .bind(Value::Array(rows).to_string()).execute(&mut *tx).await?;
    let cfg = &settings["worker.token_prices"];
    sqlx::query("DELETE FROM asset.usd_observations WHERE (token_id,observed_at) IN
       (SELECT token_id,observed_at FROM asset.usd_observations WHERE valid_until<to_timestamp($1::bigint)-$2::int*interval '1 second'
        ORDER BY valid_until,token_id LIMIT $3)")
       .bind(now).bind(service::number(cfg,"retention_s")?).bind(service::number(cfg,"batch")?).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    #[ignore = "tests/directory.mjs runs this against an isolated migrated database"]
    async fn directory() {
        use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
        use std::{net::Ipv4Addr, time::Duration};
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        let (db, port, nonce, now): (String, u16, String, i64) =
            serde_json::from_str(&line).unwrap();
        assert!(
            db.len() == 34
                && db.starts_with("t_")
                && db[2..].bytes().all(|b| b.is_ascii_hexdigit())
        );
        let supply = std::env::var("DIRECTORY_STEP").as_deref() == Ok("supply");
        let role = if supply {
            "price_fixture_worker"
        } else {
            "directory_worker"
        };
        let pool = PgPoolOptions::new()
            .max_connections(3)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(
                PgConnectOptions::new_without_pgpass()
                    .host("127.0.0.1")
                    .hostaddr(Ipv4Addr::LOCALHOST)
                    .port(port)
                    .username(role)
                    .database(&db)
                    .password(&nonce)
                    .ssl_mode(PgSslMode::Disable),
            )
            .await
            .unwrap();
        let queue = Intake::new(pool.clone(), &db, role, "worker").unwrap();
        if supply {
            market::supply::check_card(&queue).await;
            pool.close().await;
            return;
        }
        if std::env::var("DIRECTORY_STEP").as_deref() == Ok("listen") {
            assert!(multicall::Endpoint::configured().unwrap().is_empty());
            let stop = std::sync::Arc::new(DrainCancellation::new());
            let handle = stop.clone();
            let input = std::thread::spawn(move || {
                std::io::stdin().read_line(&mut String::new()).unwrap();
                handle.request_stop();
            });
            let mut service = service::Service::new("token-prices").unwrap();
            println!("listening");
            service
                .run(&queue, &stop, Duration::from_secs(3))
                .await
                .unwrap();
            input.join().unwrap();
            pool.close().await;
            return;
        }
        let settings = service::read_settings(&queue).await.unwrap();
        let feeds: Vec<Feed> = serde_json::from_str(include_str!("feeds.json")).unwrap();
        // Simulate external oracle responses independently of the recorded pool ratios.
        let mut rows = vec![];
        for (slug, answer) in [
            ("usdc", 99_900_000u64),
            ("eth", 220_000_000_000),
            ("sol", 12_000_000_000),
        ] {
            let feed = feeds.iter().find(|f| f.slug == slug).unwrap();
            let mut data = [0; 160];
            data[31] = 42;
            data[56..64].copy_from_slice(&answer.to_be_bytes());
            data[120..128].copy_from_slice(&(now - 600).to_be_bytes());
            data[159] = 42;
            rows.push(observation(feed, &data, now).unwrap());
        }
        store(&queue, &settings, now, rows).await.unwrap();
        let cfg = &settings["worker.token_prices"];
        let chains: Vec<i16> =
            sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE enabled")
                .fetch_all(&pool)
                .await
                .unwrap();
        for chain in chains {
            queue.price_tokens(chain, now * 1000, cfg).await.unwrap();
            queue.cards(chain, 128).await.unwrap();
        }
        pool.close().await;
    }

    #[test]
    fn refuses_nonpositive_future_incomplete_and_expired_rounds() {
        let feeds: Vec<Feed> = serde_json::from_str(include_str!("feeds.json")).unwrap();
        let f = &feeds[0];
        let valid = |price: i64, updated: i64, answered: u64| {
            let mut data = [0; 160];
            data[31] = 3;
            data[56..64].copy_from_slice(&price.to_be_bytes());
            if price < 0 {
                data[32..56].fill(255);
            }
            data[120..128].copy_from_slice(&updated.to_be_bytes());
            data[152..].copy_from_slice(&answered.to_be_bytes());
            observation(f, &data, 100_000)
        };
        assert_eq!(valid(99_500_000, 99999, 3).unwrap()["units"], "99500000");
        for bad in [
            valid(0, 99999, 3),
            valid(-1, 99999, 3),
            valid(1, 100001, 3),
            valid(1, 1, 3),
            valid(1, 99999, 2),
        ] {
            assert!(bad.is_none());
        }
        assert!(observation(f, &[1; 159], 100000).is_none());
        let known = Feeds::new().unwrap();
        let mut data = vec![0; 160];
        data[31] = 3;
        data[56..64].copy_from_slice(&99_500_000u64.to_be_bytes());
        data[120..128].copy_from_slice(&99_999u64.to_be_bytes());
        data[159] = 3;
        let units = |at| known.units("usdc", Some(data.clone()), at);
        assert_eq!(units(100_000).as_deref(), Some("995000000000000000"));
        assert_eq!(units(99_998), None);
        assert_eq!(known.units("usdc", None, 100_000), None);
        assert!(known.of("eth").is_some() && known.of("pepe").is_none());
    }
}
