//! Supply is sampled independently of price. A leased page has no database locks
//! during network I/O. Its revision fences a late completion after a retry.
use crate::intake::*;
use alloy_primitives::{U256, hex};
use invictus_providers::http::Client;
use serde_json::{Value, json};

const SOLANA: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
type Token = (i64, i64, Vec<u8>, String, Option<i16>);

fn erc20(data: &[u8]) -> Option<String> {
    let word: [u8; 32] = data.try_into().ok()?;
    Some(U256::from_be_bytes(word).to_string())
}

fn mint(row: &Value, standard: &str, decimals: Option<i16>) -> Option<(&'static str, String)> {
    let method = match (standard, row["owner"].as_str()?) {
        ("spl", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") => "spl_mint_supply",
        ("spl_2022", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") => "token2022_supply",
        _ => return None,
    };
    let parsed = &row["data"]["parsed"];
    let info = &parsed["info"];
    if row["executable"] != false
        || parsed["type"] != "mint"
        || info["isInitialized"] != true
        || info["decimals"].as_i64()? != i64::from(decimals?)
    {
        return None;
    }
    let raw = info["supply"].as_str()?;
    if raw.len() > 20 || !raw.bytes().all(|v| v.is_ascii_digit()) {
        return None;
    }
    Some((method, raw.parse::<u64>().ok()?.to_string()))
}

fn sample(token: &Token, method: &str, amount: String) -> Value {
    json!({"id":token.0,"revision":token.1,"method":method,"amount":amount})
}

async fn evm(
    endpoint: &multicall::Endpoint,
    client: &Client,
    tokens: &[Token],
    limits: refresh::Limits,
) -> Option<(i64, i64, Vec<Value>)> {
    let reader = endpoint.verified(client, false).await.ok()?;
    let (block, at) = logs::block_time(&reader.header("finalized").await.ok()?)?;
    let calls = tokens
        .iter()
        .map(|token| refresh::Member {
            target: hex::encode_prefixed(&token.2),
            call_data: "0x18160ddd".into(),
        })
        .collect();
    let answers = endpoint.read(client, calls, limits, Some(block)).await?;
    let rows = tokens
        .iter()
        .zip(answers)
        .filter_map(|(t, data)| Some(sample(t, "erc20_total_supply", erc20(&data?)?)))
        .collect();
    Some((block, at, rows))
}

async fn solana(url: &str, client: &Client, tokens: &[Token]) -> Option<(i64, i64, Vec<Value>)> {
    let genesis = multicall::rpc_value(client, url, "getGenesisHash", json!([]))
        .await
        .ok()?;
    let hash = genesis.as_str()?;
    if hash.len() > 44
        || !hash.starts_with(SOLANA.strip_prefix("solana:")?)
        || bs58::decode(hash).into_vec().ok()?.len() != 32
    {
        return None;
    }
    let keys = tokens
        .iter()
        .map(|t| bs58::encode(&t.2).into_string())
        .collect::<Vec<_>>();
    let result = multicall::rpc_value(
        client,
        url,
        "getMultipleAccounts",
        json!([keys,{"encoding":"jsonParsed","commitment":"finalized"}]),
    )
    .await
    .ok()?;
    let block = result["context"]["slot"].as_i64().filter(|n| *n >= 0)?;
    let accounts = result["value"].as_array()?;
    if accounts.len() != tokens.len() {
        return None;
    }
    let at = multicall::rpc_value(client, url, "getBlockTime", json!([block]))
        .await
        .ok()?
        .as_i64()?;
    let rows = tokens
        .iter()
        .zip(accounts)
        .filter_map(|(t, row)| {
            let (method, amount) = mint(row, &t.3, t.4)?;
            Some(sample(t, method, amount))
        })
        .collect();
    Some((block, at, rows))
}

fn solana_url() -> Result<Option<String>, Error> {
    for tier in ["PRIMARY", "SECONDARY", "FREE", "OFFICIAL"] {
        let Ok(raw) = std::env::var(format!("RPC_SOLANA_{tier}")) else {
            continue;
        };
        if raw.is_empty() {
            continue;
        }
        let url = url::Url::parse(&raw).map_err(|_| Error::InvalidConfig)?;
        if raw.len() > 2048
            || url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.domain().is_none()
            || url.port_or_known_default() != Some(443)
        {
            return Err(Error::InvalidConfig);
        }
        return Ok(Some(raw));
    }
    Ok(None)
}

async fn claim(queue: &Intake, chain: &str, cfg: &Value) -> Result<Vec<Token>, Error> {
    let mut tx = queue.pool.begin().await?;
    set_transaction_limits(&mut tx).await?;
    queue.require_owner(&mut tx, true).await?;
    let tokens=sqlx::query_as("WITH page AS (
        SELECT q.token_id FROM asset.supply_due q JOIN network.chains c USING(chain_no)
        WHERE c.caip2=$1 AND c.enabled AND q.next_at<=now()
        ORDER BY q.next_at,q.token_id LIMIT $2 FOR UPDATE OF q SKIP LOCKED
      ) UPDATE asset.supply_due q SET revision=q.revision+1,next_at=now()+$3::int*interval '1 second'
      FROM page p JOIN asset.tokens t USING(token_id)
      WHERE p.token_id=q.token_id RETURNING q.token_id,q.revision,t.address::bytea,t.standard,t.decimals::smallint")
        .bind(chain).bind(service::number(cfg,"batch")?).bind(service::number(cfg,"retry_s")?)
        .fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(tokens)
}

async fn store(
    queue: &Intake,
    cfg: &Value,
    block: i64,
    at: i64,
    rows: Vec<Value>,
) -> Result<(), Error> {
    if u32::try_from(at).is_err() {
        return Ok(());
    }
    let mut tx = queue.pool.begin().await?;
    set_transaction_limits(&mut tx).await?;
    queue.require_owner(&mut tx, true).await?;
    sqlx::query(include_str!("supply.sql"))
        .bind(Value::Array(rows).to_string())
        .bind(block)
        .bind(service::number(cfg, "interval_s")?)
        .bind(service::number(cfg, "max_age_s")?)
        .bind(at)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(in crate::intake) async fn read(
    queue: &Intake,
    client: &Client,
    endpoints: &[multicall::Endpoint],
    settings: &Value,
    stop: &DrainCancellation,
) -> Result<(), Error> {
    let cfg = &settings["worker.supply"];
    let limits = refresh::Settings::parse(&settings["worker.refresh"])
        .ok_or(Error::InvalidConfig)?
        .multicall;
    for endpoint in endpoints {
        if stop.stop_requested() {
            return Ok(());
        }
        let tokens = claim(queue, endpoint.chain, cfg).await?;
        if !tokens.is_empty()
            && let Some((block, at, rows)) = evm(endpoint, client, &tokens, limits).await
        {
            store(queue, cfg, block, at, rows).await?;
        }
    }
    if !stop.stop_requested()
        && let Some(url) = solana_url()?
    {
        let tokens = claim(queue, SOLANA, cfg).await?;
        if !tokens.is_empty()
            && let Some((block, at, rows)) = solana(&url, client, &tokens).await
        {
            store(queue, cfg, block, at, rows).await?;
        }
    }
    Ok(())
}

// prices.mjs invokes this after the price role has populated its own schedule.
#[cfg(test)]
pub(super) async fn check_card(queue: &Intake) {
    let settings = service::read_settings(queue).await.unwrap();
    let cfg = &settings["worker.supply"];
    let tokens = claim(queue, "eip155:8453", cfg).await.unwrap();
    let t = tokens.iter().find(|t| t.0 == 3).unwrap();
    let mut word = [0; 32];
    word[24..].copy_from_slice(&12_345_678_901_234u64.to_be_bytes());
    let at: i64 = sqlx::query_scalar(
        "SELECT floor(extract(epoch FROM latest_time))::bigint FROM network.heads WHERE chain_no=1",
    )
    .fetch_one(&queue.pool)
    .await
    .unwrap();
    store(
        queue,
        cfg,
        91,
        at - 2,
        vec![sample(t, "erc20_total_supply", erc20(&word).unwrap())],
    )
    .await
    .unwrap();
    assert!(claim(queue, "eip155:8453", cfg).await.unwrap().is_empty());
    queue.cards(1, 128).await.unwrap();
    let verified:bool=sqlx::query_scalar("SELECT fdv_usd=12345678.901234 AND market_cap_usd IS NULL
        AND circulating_pct IS NULL AND gaps?'market_cap_usd'
        AND EXISTS (SELECT FROM asset.supply_snapshots WHERE token_id=3 AND total_supply=12345678901234
            AND block_number=91 AND circulating IS NULL
            AND (observed_at,valid_until)=(SELECT observed_at,valid_until FROM asset.supply_due WHERE token_id=3))
        FROM market.pool_cards WHERE pool_id=5").fetch_one(&queue.pool).await.unwrap();
    assert!(verified);
    refresh_during_sample(queue, &settings, at - 1).await;
}

#[cfg(test)]
async fn refresh_during_sample(queue: &Intake, settings: &Value, at: i64) {
    let cfg = &settings["worker.supply"];
    sqlx::raw_sql(
        "UPDATE asset.supply_due SET next_at=now() WHERE token_id=3;
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
         VALUES (3,to_timestamp(1900000070),to_timestamp(1900000370),0.999,'chainlink');
         UPDATE market.pool_due SET price_at=now() WHERE pool_id=5",
    )
    .execute(&queue.pool)
    .await
    .unwrap();
    let tokens = claim(queue, "eip155:8453", cfg).await.unwrap();
    let claimed = tokens.iter().find(|t| t.0 == 3).unwrap();
    assert!(claim(queue, "eip155:8453", cfg).await.unwrap().is_empty());
    let rows = vec![sample(
        claimed,
        "erc20_total_supply",
        "12345678901235".into(),
    )];

    let mut gate = queue.pool.begin().await.unwrap();
    sqlx::query("SELECT FROM asset.prices WHERE token_id=3 FOR UPDATE")
        .execute(&mut *gate)
        .await
        .unwrap();
    let (price, supply) = tokio::join!(
        queue.price_tokens(1, 1_900_000_075_000, &settings["worker.token_prices"]),
        async {
            wait_for_price_writers(&mut gate, 1).await;
            let (stored, ()) = tokio::join!(store(queue, cfg, 92, at, rows), async {
                wait_for_price_writers(&mut gate, 2).await;
                gate.rollback().await.unwrap();
            });
            stored
        }
    );
    assert!(price.unwrap().stored > 0);
    supply.unwrap();
    let committed: bool = sqlx::query_scalar(
        "SELECT p.price_usd=0.999 AND p.state='exact' AND p.total_supply=12345678901235
           AND q.revision=$1+1 AND q.block_number=92
           AND q.next_at=q.observed_at+$2::int*interval '1 second'
           AND EXISTS (SELECT FROM asset.supply_snapshots n WHERE n.token_id=p.token_id
             AND n.observed_at=q.observed_at AND n.block_number=92 AND n.total_supply=p.total_supply)
         FROM asset.prices p JOIN asset.supply_due q USING(token_id) WHERE p.token_id=3",
    )
    .bind(claimed.1)
    .bind(service::number(cfg, "interval_s").unwrap())
    .fetch_one(&queue.pool)
    .await
    .unwrap();
    assert!(
        committed,
        "the sample must replace the claim's retry deadline"
    );
}

#[cfg(test)]
async fn wait_for_price_writers(db: &mut sqlx::PgConnection, count: i64) {
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        loop {
            let blocked: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks WHERE NOT granted
                 AND (transactionid=pg_current_xact_id()::xid OR relation='asset.prices'::regclass)",
            )
            .fetch_one(&mut *db)
            .await
            .unwrap();
            if blocked == count {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        }
    })
    .await
    .expect("workers did not queue for the same price");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn total_supply_is_an_unsigned_word() {
        assert_eq!(erc20(&[255; 32]), Some(U256::MAX.to_string()));
        assert_eq!(erc20(&[0; 32]).as_deref(), Some("0"));
        assert_eq!(erc20(&[0; 31]), None);
        assert_eq!(erc20(&[0; 33]), None);
    }
    #[test]
    fn mint_requires_its_program_scale_and_initialized_state() {
        let mut row = json!({"owner":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","executable":false,
            "data":{"parsed":{"type":"mint","info":{"isInitialized":true,"decimals":6,"supply":"18446744073709551615"}}}});
        assert_eq!(
            mint(&row, "spl", Some(6)),
            Some(("spl_mint_supply", u64::MAX.to_string()))
        );
        assert_eq!(mint(&row, "spl_2022", Some(6)), None);
        assert_eq!(mint(&row, "spl", Some(9)), None);
        row["owner"] = json!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
        assert!(mint(&row, "spl_2022", Some(6)).is_some());
        row["data"]["parsed"]["info"]["isInitialized"] = json!(false);
        assert_eq!(mint(&row, "spl_2022", Some(6)), None);
    }
}
