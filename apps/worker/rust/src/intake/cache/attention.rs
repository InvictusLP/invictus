use crate::intake::*;
use serde_json::{Value, json};

pub struct Pass<'a> {
    pub env: &'a str,
    pub now_ms: i64,
    pub batch: usize,
    pub stop: &'a DrainCancellation,
}

pub(in crate::intake) const LEVELS: [&str; 3] = ["hot", "warm", "cooling"];

impl Pass<'_> {
    pub(in crate::intake) fn validate(&self) -> Result<(), Error> {
        if !(1..=1000).contains(&self.batch)
            || !matches!(self.env, "local" | "staging" | "production")
            || !(0..=9_007_199_254_740_991).contains(&self.now_ms)
        {
            return Err(Error::InvalidConfig);
        }
        if self.stop.stop_requested() {
            return Err(Error::NotReady);
        }
        Ok(())
    }
    fn key(&self, chain: &str, level: &str) -> String {
        format!("{}:att:{level}:{chain}", self.env)
    }
    fn trim(&self, chain: &str, level: &str) -> Vec<String> {
        vec![
            "ZREMRANGEBYSCORE".into(),
            self.key(chain, level),
            "-inf".into(),
            self.now_ms.to_string(),
        ]
    }
    pub(in crate::intake) fn page(&self, chain: &str, level: &str, offset: usize) -> Vec<String> {
        vec![
            "ZRANGEBYSCORE".into(),
            self.key(chain, level),
            format!("({}", self.now_ms),
            "+inf".into(),
            "LIMIT".into(),
            offset.to_string(),
            self.batch.to_string(),
        ]
    }

    pub(in crate::intake) fn ids(&self, page: Value) -> Result<Vec<i64>, Error> {
        let values = page
            .as_array()
            .filter(|v| v.len() <= self.batch)
            .ok_or(Error::InvalidConfig)?;
        values
            .iter()
            .map(|v| {
                v.as_str()
                    .and_then(|s| s.parse::<i64>().ok())
                    .filter(|n| *n > 0)
                    .ok_or(Error::InvalidConfig)
            })
            .collect()
    }
}

impl Intake {
    /// Trim the three sorted sets. Enqueue uncovered pools by page, using queue uniqueness across levels.
    pub async fn attention_trim(
        &self,
        job: &queue::Job,
        pass: &Pass<'_>,
        cache: &mut impl Cache,
    ) -> Result<u64, Error> {
        let chain = job.chain("attention-trim")?;
        pass.validate()?;
        for level in LEVELS {
            cache.command(pass.trim(&chain, level)).await?;
        }
        let mut added = 0;
        for level in LEVELS {
            let mut offset = 0;
            loop {
                self.renew(job).await?;
                pass.validate()?;
                let ids = pass.ids(cache.command(pass.page(&chain, level, offset)).await?)?;
                let size = ids.len();
                if size == 0 {
                    break;
                }
                pass.validate()?;
                added+=self.apply_effect(job,false,async |conn|{
                    let pools:Vec<(String,String,String,String,Vec<u8>)>=sqlx::query_as(
                        "SELECT pr.slug,v.slug,d.slug,v.pool_model,p.pool_ref FROM market.pools p
                         JOIN network.chains c USING(chain_no)
                         JOIN dex.variants v USING(variant_id)
                         JOIN dex.protocols pr USING(protocol_id)
                         JOIN dex.deployments d USING(deployment_id)
                         WHERE p.pool_id=ANY($1::bigint[]) AND c.caip2=$2
                         AND NOT EXISTS (SELECT FROM market.candle_coverage k WHERE k.pool_id=p.pool_id
                           AND k.source IN ('history','provider')) ORDER BY p.pool_id")
                        .bind(ids).bind(&chain).fetch_all(&mut *conn).await?;
                    let mut requests=Vec::with_capacity(pools.len());
                    for (protocol,variant,deployment,model,raw) in pools{
                        let (kind,value)=if model=="account"{
                            ("account",bs58::encode(raw).into_string())
                        }else{
                            use std::fmt::Write;
                            let mut hex=String::from("0x");
                            for byte in raw{write!(hex,"{byte:02x}").map_err(|_|Error::InvalidConfig)?;}
                            (if model=="contract"{"address"}else{"id"},hex)
                        };
                        let pool=json!({"chain":chain,"protocol":protocol,"variant":variant,"deployment":deployment,
                            "poolKey":{"kind":kind,"value":value}});
                        requests.push(queue::Request::pool(pool,None)?.history_row());
                    }
                    if requests.is_empty(){return Ok(0);}
                    let input=Value::Array(requests).to_string();
                    let inserted=sqlx::query("INSERT INTO worker_job.jobs(kind,key,payload)
                       SELECT 'pool-history',key,payload FROM jsonb_to_recordset($1::text::jsonb) x(key text,payload text)
                       ORDER BY key ON CONFLICT(kind,key) DO NOTHING").bind(&input).execute(&mut *conn).await?;
                    let ok:bool=sqlx::query_scalar("SELECT NOT EXISTS(
                       SELECT FROM jsonb_to_recordset($1::text::jsonb) x(key text,payload text)
                       WHERE NOT EXISTS(SELECT FROM worker_job.jobs j WHERE j.kind='pool-history'
                         AND j.key=x.key AND j.payload=x.payload FOR SHARE))").bind(input).fetch_one(conn).await?;
                    if !ok{return Err(Error::ReceiptNotRecorded);}
                    Ok(inserted.rows_affected())
                }).await?;
                if size < pass.batch {
                    break;
                }
                offset = offset.checked_add(pass.batch).ok_or(Error::InvalidConfig)?;
            }
        }
        self.complete(job, async |_| Ok(added)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typescript_expiry_and_page_boundaries() {
        let pass = Pass {
            env: "local",
            now_ms: 1700000000123,
            batch: 5,
            stop: &DrainCancellation::new(),
        };
        let chain = "eip155:8453";
        let commands: Vec<_> = LEVELS
            .map(|l| pass.trim(chain, l))
            .into_iter()
            .chain(LEVELS.map(|l| pass.page(chain, l, 5)))
            .collect();
        let expected: Vec<Vec<String>> =
            serde_json::from_str(include_str!("../../../tests/fixtures/attention.json")).unwrap();
        assert_eq!(commands, expected);
        assert!(pass.ids(json!(["-1"])).is_err());
        assert!(pass.ids(json!(["1", "2", "3", "4", "5", "6"])).is_err());
    }
}
