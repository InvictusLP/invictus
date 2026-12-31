//! The seed role owns the registry. The follower never runs this at startup.
use super::env;
use crate::{evm, store::Error};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection};
use std::collections::BTreeMap;

#[derive(Deserialize)]
struct Shape {
    family: String,
    singleton: bool,
}
#[derive(Deserialize)]
struct Registry {
    variants: BTreeMap<String, Shape>,
    programs: Vec<Value>,
}

#[derive(Deserialize)]
struct Manager {
    chain: String,
    pair: String,
    address: String,
    view: Option<String>,
}

fn managers() -> Result<String, Error> {
    let rows: Vec<Manager> =
        serde_json::from_str(include_str!("managers.json")).map_err(|_| "invalid managers")?;
    rows.into_iter()
        .map(|m| {
            let address: alloy_primitives::Address =
                m.address.parse().map_err(|_| "invalid manager address")?;
            let view = m
                .view
                .map(|s| {
                    s.parse::<alloy_primitives::Address>()
                        .map(alloy_primitives::hex::encode)
                })
                .transpose()
                .map_err(|_| "invalid state view")?;
            if (m.pair == "uniswap/v4") != view.is_some() {
                return Err("missing or unexpected state view".into());
            }
            Ok(
                json!({"view":view,"chain":m.chain,"slug":m.pair.replace('/',"-"),
                "addressHex":alloy_primitives::hex::encode(address)}),
            )
        })
        .collect::<Result<Value, Error>>()
        .map(|rows| rows.to_string())
}

fn deployments() -> Result<Vec<Value>, Error> {
    let registry: Registry =
        serde_json::from_str(include_str!("registry.json")).map_err(|_| "invalid registry")?;
    let mut rows = Vec::new();
    for b in evm::config::bindings().map_err(|_| "invalid EVM registry")? {
        let (protocol, variant) = b.pair.split_once('/').ok_or("invalid pair")?;
        let shape = registry.variants.get(&b.pair).ok_or("missing variant")?;
        let hooked = shape.family == "singleton";
        let family: &str = if hooked { "tick" } else { &shape.family };
        let (position, accrue) = match family {
            "reserve" => ("lp_token", "in_reserves"),
            "bin" | "oracle" => ("bin_shares", "in_bins"),
            _ => ("nft", "claimable"),
        };
        let mut addresses = b.contracts.iter().map(|(a, _)| a);
        let address = addresses.next().ok_or("missing emitter")?;
        if addresses.any(|a| a != address) {
            return Err("ambiguous emitter".into());
        }
        rows.push(json!({
            "chain": b.chain, "vm":"evm", "protocol":protocol, "variant":variant,
            "family":family,"hooked":hooked,"positionModel":position,"feesAccrue":accrue,
            "poolModel": if shape.singleton {"singleton"} else {"contract"},
            "role": if shape.singleton {"pool_manager"} else {"factory"},
            "feeKind": if hooked || family=="oracle" {"dynamic"} else {"fixed"},
            "source":"the indexer configuration","addressHex":address.strip_prefix("0x").ok_or("invalid emitter")?
        }));
    }
    rows.extend(registry.programs);
    rows.push(json!({
        "chain":"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp","vm":"svm",
        "protocol":"pump","variant":"pumpswap","family":"reserve","hooked":false,
        "positionModel":"lp_token","feesAccrue":"in_reserves","poolModel":"account",
        "role":"program","feeKind":"dynamic","source":"pump-fun/pump-public-docs idl/pump_amm.json",
        "addressHex":alloy_primitives::hex::encode(invictus_protocols::pump::layouts::PROGRAM.to_bytes())
    }));
    Ok(rows)
}

async fn install(db: &mut PgConnection) -> Result<(), Error> {
    let chains = env::chains()?;
    let rows = deployments()?;
    let pairs = rows.len();
    let data = Value::Array(rows);
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('indexer.seedRegistry'))")
        .execute(&mut *tx)
        .await?;
    let solana =
        sqlx::query_as("SELECT key,value::text FROM system.settings WHERE key='indexer.solana'")
            .fetch_all(&mut *tx)
            .await?;
    let settings = super::settings::resolve(solana.into_iter().collect(), &mut Default::default())?;
    let window_slots = i32::try_from(settings.settings.solana.window_slots.get())
        .map_err(|_| "invalid slot window")?;
    let mut svm = vec![];
    for chain in &chains {
        let (vm, window) = match &chain.evm {
            Some(evm) => (
                "evm",
                i32::try_from(evm.bound.get()).map_err(|_| "invalid fork bound")?,
            ),
            None => {
                svm.push(chain.id.clone());
                ("svm", window_slots)
            }
        };
        sqlx::query("INSERT INTO network.chains(chain_no,caip2,slug,vm,name,confirmations,reorg_window,sign_window_ms,enabled)
          SELECT (SELECT coalesce(max(chain_no),0)+1 FROM network.chains),$1,$2,$3,$2,1,$4,1000,$5
          WHERE NOT EXISTS (SELECT FROM network.chains WHERE caip2=$1)")
          .bind(&chain.id).bind(chain.slug.to_ascii_lowercase()).bind(vm).bind(window)
          .bind(data.as_array().is_some_and(|entries|entries.iter().any(|entry|entry["chain"]==chain.id)))
          .execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE network.chains SET reorg_window=$1 WHERE caip2=ANY($2) AND vm='svm' AND reorg_window<>$1")
        .bind(window_slots).bind(&svm).execute(&mut *tx).await?;
    // Preserve configuration order, including conflicts, for the same generated IDs as TypeScript.
    let input = data.to_string();
    for sql in [
        "INSERT INTO dex.protocols(slug,name)
         SELECT j->>'protocol',j->>'protocol' FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY x(j,i)
         ORDER BY i ON CONFLICT(slug) DO NOTHING",
        "INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue,has_hooks)
         SELECT p.protocol_id,j->>'variant',j->>'vm',j->>'family',j->>'poolModel',j->>'positionModel',
            j->>'feeKind',j->>'feesAccrue',(j->>'hooked')::boolean
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY x(j,i)
         JOIN dex.protocols p ON p.slug=j->>'protocol'
         ORDER BY i ON CONFLICT(protocol_id,slug) DO NOTHING",
        "INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source)
         SELECT c.chain_no,j->>'vm',v.variant_id,p.slug||'-'||v.slug,j->>'source'
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY x(j,i)
         JOIN network.chains c ON c.caip2=j->>'chain'
         JOIN dex.protocols p ON p.slug=j->>'protocol'
         JOIN dex.variants v ON v.protocol_id=p.protocol_id AND v.slug=j->>'variant'
         ORDER BY i ON CONFLICT(chain_no,variant_id,slug) DO NOTHING",
        "INSERT INTO dex.contracts(deployment_id,role,vm,address)
         SELECT d.deployment_id,j->>'role',j->>'vm',decode(j->>'addressHex','hex')
         FROM jsonb_array_elements($1::jsonb) j
         JOIN network.chains c ON c.caip2=j->>'chain'
         JOIN dex.protocols p ON p.slug=j->>'protocol'
         JOIN dex.variants v ON v.protocol_id=p.protocol_id AND v.slug=j->>'variant'
         JOIN dex.deployments d ON d.chain_no=c.chain_no AND d.variant_id=v.variant_id AND d.slug=p.slug||'-'||v.slug
         ON CONFLICT(deployment_id,role) DO NOTHING",
    ] {
        sqlx::query(sql).bind(&input).execute(&mut *tx).await?;
    }
    sqlx::query(
        "INSERT INTO dex.contracts(deployment_id,role,vm,address)
         SELECT d.deployment_id,m.role,d.vm,decode(m.addr,'hex')
         FROM jsonb_array_elements($1::jsonb) j
         JOIN network.chains c ON c.caip2=j->>'chain'
         JOIN dex.deployments d ON d.chain_no=c.chain_no AND d.slug=j->>'slug'
         CROSS JOIN LATERAL (VALUES ('position_manager',j->>'addressHex'),('state_view',j->>'view')) m(role,addr)
         WHERE m.addr IS NOT NULL
         ON CONFLICT(deployment_id,role) DO NOTHING",
    )
    .bind(managers()?)
    .execute(&mut *tx)
    .await?;
    let mut anchors: Vec<Value> =
        serde_json::from_str(include_str!("anchors.json")).map_err(|_| "invalid asset registry")?;
    for row in &mut anchors {
        let address = row["address"].as_str().ok_or("missing registry address")?;
        let raw = if let Some(hex) = address.strip_prefix("0x") {
            alloy_primitives::hex::decode(hex).map_err(|_| "invalid ERC20 address")?
        } else {
            invictus_protocols::solana::from_base58(address).ok_or("invalid mint")?
        };
        row["raw"] = json!(alloy_primitives::hex::encode(raw));
    }
    let tokens = Value::Array(anchors).to_string();
    let natives = chains
        .iter()
        .map(|c| json!({"chain":c.id,"symbol":c.gas.symbol,"name":c.gas.name,"decimals":c.gas.decimals}))
        .collect::<Value>()
        .to_string();
    sqlx::query("INSERT INTO asset.groups(slug,name,class,peg)
         SELECT DISTINCT j->>'slug',upper(j->>'slug'),j->>'tier',CASE WHEN j->>'tier'='stable' THEN 'USD' END
         FROM jsonb_array_elements($1::jsonb) j ORDER BY 1 ON CONFLICT(slug) DO NOTHING")
        .bind(&tokens).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO asset.tokens AS t(chain_no,vm,standard,decimals,symbol,name,group_id,issuance,trust_tier)
         SELECT c.chain_no,c.vm,'native',n.decimals,n.symbol,n.name,g.group_id,CASE WHEN g.group_id IS NOT NULL THEN 'canonical' END,'trusted'
         FROM jsonb_to_recordset($1::jsonb) n(chain text,symbol text,name text,decimals smallint)
         JOIN network.chains c ON c.caip2=n.chain LEFT JOIN asset.groups g ON g.slug=lower(n.symbol)
         ORDER BY c.chain_no ON CONFLICT(chain_no) WHERE standard='native' DO UPDATE SET decimals=excluded.decimals,
           symbol=excluded.symbol,name=excluded.name,group_id=excluded.group_id,issuance=excluded.issuance,
           trust_tier=excluded.trust_tier
         WHERE t.symbol IS NULL")
        .bind(&natives).execute(&mut *tx).await?;
    for sql in [
        "INSERT INTO asset.tokens AS t(chain_no,vm,standard,address,decimals,symbol,name,group_id,issuance,trust_tier)
         SELECT c.chain_no,c.vm,CASE WHEN c.vm='svm' THEN 'spl' ELSE 'erc20' END,
           decode(j->>'raw','hex'),(j->>'decimals')::smallint,j->>'symbol',
           CASE j->>'symbol' WHEN 'USDC' THEN 'USD Coin' WHEN 'USDT' THEN 'Tether USD'
             WHEN 'USDG' THEN 'Global Dollar' WHEN 'WETH' THEN 'Wrapped Ether' WHEN 'WBNB' THEN 'Wrapped BNB'
             WHEN 'SOL' THEN 'Wrapped SOL' END,g.group_id,j->>'issuance','trusted'
         FROM jsonb_array_elements($1::jsonb) j JOIN network.chains c ON c.caip2=j->>'chain'
         JOIN asset.groups g ON g.slug=j->>'slug' ORDER BY c.chain_no,g.slug
         ON CONFLICT(chain_no,address) DO UPDATE SET group_id=excluded.group_id,issuance=excluded.issuance,trust_tier=excluded.trust_tier,
           decimals=coalesce(t.decimals,excluded.decimals),symbol=coalesce(t.symbol,excluded.symbol),name=coalesce(t.name,excluded.name)
         WHERE t.group_id IS NULL AND (t.decimals IS NULL OR t.decimals=excluded.decimals)",
        "UPDATE asset.tokens t SET equivalent_id=n.token_id,equivalence='wrapper'
         FROM jsonb_array_elements($1::jsonb) j JOIN network.chains c ON c.caip2=j->>'chain'
         JOIN asset.tokens n ON n.chain_no=c.chain_no AND n.standard='native'
         WHERE j->>'tier'='native' AND t.chain_no=n.chain_no AND t.group_id=n.group_id
           AND t.address=decode(j->>'raw','hex') AND t.equivalent_id IS NULL
           AND NOT EXISTS(SELECT FROM market.pairs p WHERE t.token_id IN(p.token_a_id,p.token_b_id))",
        "INSERT INTO asset.anchors(token_id,tier,rank,registry_version)
         SELECT t.token_id,j->>'tier',i::smallint,1
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY a(j,i)
         JOIN network.chains c ON c.caip2=j->>'chain' JOIN asset.groups g ON g.slug=j->>'slug'
         JOIN asset.tokens t ON t.chain_no=c.chain_no AND (t.address=decode(j->>'raw','hex') OR (t.standard='native' AND j->>'tier'='native'))
           AND t.group_id=g.group_id AND t.decimals=(j->>'decimals')::smallint
         ON CONFLICT(token_id) DO NOTHING"
    ] {
        sqlx::query(sql).bind(&tokens).execute(&mut *tx).await?;
    }
    let retired = sqlx::query(
        "UPDATE dex.deployments d SET status='retired' FROM network.chains c
        WHERE c.chain_no=d.chain_no AND (d.vm='evm' OR c.caip2=ANY($2)) AND d.status<>'retired'
        AND NOT EXISTS(SELECT FROM jsonb_array_elements($1::jsonb) j
          WHERE j->>'chain'=c.caip2 AND (j->>'protocol')||'-'||(j->>'variant')=d.slug)",
    )
    .bind(&input)
    .bind(&svm)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    tx.commit().await?;
    println!(
        "{}",
        json!({"chains":chains.len(),"pairs":pairs,"retired":retired})
    );
    Ok(())
}

pub async fn seed(get: impl Fn(&str) -> Option<String>) -> Result<(), &'static str> {
    let mut db = PgConnection::connect_with(&env::database(&get)?)
        .await
        .map_err(|_| "seed connection failed")?;
    install(&mut db).await.map_err(|e| match e {
        Error::Invalid(reason) => reason,
        _ => "registry transaction failed",
    })
}
