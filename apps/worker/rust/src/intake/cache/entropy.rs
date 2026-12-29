//! Check one attention page per configured chain at its indexer watermark.
//! A changed or missing watermark discards the page and preserves the cursor.
use crate::intake::*;
use refresh::{Member, Page};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

#[derive(Default)]
pub struct Verifier {
    offsets: HashMap<(String, String), usize>,
}

#[derive(Default, Serialize)]
struct Check {
    deployment: i32,
    block: i64,
    checked: i32,
    differences: Vec<Value>,
}

#[derive(Default)]
struct Batch {
    checks: BTreeMap<i32, Check>,
    repairs: Vec<Vec<String>>,
}

async fn watermark(cache: &mut impl Cache, env: &str, chain: &str) -> Result<Option<i64>, Error> {
    let value = cache
        .command(vec![
            "HGET".into(),
            format!("{env}:wm:{chain}"),
            "block".into(),
        ])
        .await?;
    Ok(value
        .as_str()
        .filter(|s| s.len() <= 15 && s.bytes().all(|c| c.is_ascii_digit()))
        .and_then(|s| s.parse().ok()))
}

pub struct Tick<'a> {
    pub env: &'a str,
    pub level: &'a str,
    pub now_ms: i64,
    pub chains: &'a [&'a str],
    pub stop: &'a DrainCancellation,
}

impl Verifier {
    /// Pass the configured readers only. No cache mutation if the pinned page cannot be read.
    pub async fn guarded_pass(
        &mut self,
        queue: &Intake,
        tick: Tick<'_>,
        cache: &mut impl Cache,
        client: &invictus_providers::http::Client,
        endpoints: &[multicall::Endpoint],
    ) -> Result<(), Error> {
        if tick.stop.stop_requested() {
            return Ok(());
        }
        if tick
            .chains
            .iter()
            .any(|&chain| !endpoints.iter().any(|endpoint| endpoint.chain == chain))
        {
            return Err(Error::InvalidConfig);
        }
        let settings = service::read_settings(queue).await?;
        let limits = refresh::Settings::parse(&settings["worker.refresh"])
            .ok_or(Error::InvalidConfig)?
            .multicall;
        self.pass(queue, tick, cache, async |chain, members, block| {
            let endpoint = endpoints.iter().find(|e| e.chain == chain)?;
            let answers = endpoint.read(client, members, limits, Some(block)).await?;
            Some(Page { block, answers })
        })
        .await
    }

    pub async fn pass(
        &mut self,
        queue: &Intake,
        tick: Tick<'_>,
        cache: &mut impl Cache,
        mut read: impl AsyncFnMut(&str, Vec<Member>, i64) -> Option<Page>,
    ) -> Result<(), Error> {
        use service::{number, read_settings, settle_read};
        let Tick {
            env,
            level,
            now_ms,
            chains,
            stop,
        } = tick;
        if stop.stop_requested() {
            return Ok(());
        }
        if chains.is_empty()
            || chains.len() > 7
            || chains.iter().enumerate().any(|(i, c)| {
                !matches!(crate::outbox::caip2(c), Some(("eip155", _))) || chains[..i].contains(c)
            })
        {
            return Err(Error::InvalidConfig);
        }
        let settings = read_settings(queue).await?;
        let cfg = &settings["worker.anti_entropy"];
        let pass = attention::Pass {
            env,
            now_ms,
            stop,
            batch: number(cfg, "batch")? as usize,
        };
        pass.validate()?;
        let cadence = i64::from(number(cfg, &format!("{level}_ms"))?);
        let kind = "anti-entropy";
        let request = queue::Request::tick(kind, level, now_ms, cadence)?;
        if queue.enqueue(&request).await? {
            sqlx::query("SELECT worker_job.sweep($1,1000)")
                .bind(kind)
                .execute(&queue.pool)
                .await?;
        }
        let ttl = number(&settings["worker.lease"], "ttl_ms")?;
        let Some(job) = queue.claim_scope(kind, Some(level), ttl, stop).await? else {
            return Ok(());
        };
        let mut next = Vec::new();
        let result=async {
            let payload:Value=serde_json::from_str(job.payload()).map_err(|_|Error::InvalidConfig)?;
            let tick=payload["tick"].as_i64().ok_or(Error::InvalidConfig)?;
            let expected=queue::Request::tick(kind,level,tick,1)?;
            if !job.matches(&expected) || payload!=json!({"level":level,"tick":tick}){return Err(Error::InvalidConfig)}
            let mut batch=Batch::default();
            for &chain in chains {
                pass.validate()?;
                queue.renew(&job).await?;
                let key=(level.to_owned(),chain.to_owned());
                let offset=self.offsets.get(&key).copied().unwrap_or(0);
                let block=watermark(cache,env,chain).await?;
                let ids=pass.ids(cache.command(pass.page(chain,level,offset)).await?)?;
                if ids.is_empty(){next.push((key,0));continue}
                let Some(block)=block else {continue};
                let targets=refresh::targets(queue,chain,&ids).await?;
                let planned:Vec<_>=ids.iter().filter_map(|id|{
                    let id=id.to_string();
                    let target=targets.get(&id)?;
                    Some((id,target.deployment,target.calls("active-liquidity")?))
                }).collect();
                if !planned.is_empty(){
                    let mut cmd=vec!["EVAL".into(),include_str!("fields.lua").into(),planned.len().to_string()];
                    cmd.extend(planned.iter().map(|(id,_,_)|format!("{env}:pool:{id}")));
                    cmd.extend(["sqrt_price".into(),"tick".into(),"liquidity".into()]);
                    let mut index=Vec::new();
                    let mut calls=Vec::new();
                    for (id,deployment,pair) in planned{index.push((id,deployment));calls.extend(pair)}
                    let page=service::read_with_lease(queue,&job,&settings,read(chain,calls,block)).await?.filter(|p|p.block==block && p.answers.len()==index.len()*2).ok_or(Error::NotReady)?;
                    let held=cache.command(cmd).await?;
                    if watermark(cache,env,chain).await?!=Some(block){continue}
                    let stored=held.as_array().filter(|v|v.len()==index.len()).ok_or(Error::Storage)?;
                    for (((id,deployment),row),answers) in index.into_iter().zip(stored).zip(page.answers.chunks_exact(2)){
                        let Some(fields)=refresh::decode("active-liquidity",answers) else {continue};
                        let values=row.as_array().filter(|v|v.len()==3).ok_or(Error::Storage)?;
                        let check=batch.checks.entry(deployment).or_insert_with(||Check{deployment,block,..Check::default()});
                        check.checked+=1;
                        let before=check.differences.len();
                        for ((name,value),old) in fields.iter().zip(values){
                            if old.as_str()!=Some(value){
                                check.differences.push(json!({"subject":id,"field":name,"stored":old.as_str(),"onchain":value}));
                            }
                        }
                        if check.differences.len()!=before {batch.repairs.push(refresh::publish(env,&id,block,fields))}
                    }
                }else if watermark(cache,env,chain).await?!=Some(block){continue}
                next.push((key,if ids.len()==pass.batch{offset.checked_add(ids.len()).ok_or(Error::InvalidConfig)?}else{0}));
            }
            pass.validate()?;
            let rows=serde_json::to_string(&batch.checks.values().collect::<Vec<_>>()).map_err(|_|Error::InvalidConfig)?;
            queue.complete(&job,async |conn|{
                if !batch.checks.is_empty(){
                    sqlx::query(include_str!("record_checks.sql")).bind(rows).execute(&mut *conn).await?;
                }
                for calls in batch.repairs.chunks(pass.batch){
                    pass.validate()?;
                    job.renew_on(conn).await?;
                    refresh::pipeline(cache,calls.to_vec()).await?;
                }
                Ok(())
            }).await
        }.await;
        settle_read(queue, &job, result).await?;
        self.offsets.extend(next);
        Ok(())
    }
}
