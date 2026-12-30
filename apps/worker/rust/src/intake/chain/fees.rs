//! One Aerodrome factory page. Reads precede the transaction, and cursor advancement follows commit.
use crate::intake::*;

pub struct Call {
    pub factory: [u8; 20],
    pub data: [u8; 68],
}

fn call(factory: [u8; 20], pool: [u8; 20], stable: bool) -> Call {
    let mut data = [0; 68];
    // getFee(address,bool), followed by two big-endian ABI words.
    data[..4].copy_from_slice(&[0xcc, 0x56, 0xb2, 0xc5]);
    data[16..36].copy_from_slice(&pool);
    data[67] = u8::from(stable);
    Call { factory, data }
}

fn ppb(word: Option<[u8; 32]>) -> Option<i64> {
    let word = word?;
    if word[..30].iter().any(|&byte| byte != 0) {
        return None;
    }
    let bps = u16::from_be_bytes([word[30], word[31]]);
    (bps <= 10000).then(|| i64::from(bps) * 100000)
}

pub struct FeePage {
    pub cursor: i64,
    pub taken: usize,
    pub stored: usize,
}

impl Intake {
    pub async fn pool_fees(
        &self,
        job: &queue::Job,
        after: i64,
        batch: i32,
        now_ms: i64,
        max_age_s: i32,
        read: impl AsyncFnOnce(Vec<Call>) -> Result<Vec<Option<[u8; 32]>>, Error>,
    ) -> Result<FeePage, Error> {
        let chain = job.chain("pool-fee")?;
        if !(1..=500).contains(&batch)
            || !(1..=31536000).contains(&max_age_s)
            || after < 0
            || !(0..=253402300799999).contains(&now_ms)
        {
            return Err(Error::InvalidConfig);
        }
        let rows: Vec<(i64, Vec<u8>, Vec<u8>, bool)> = sqlx::query_as(
            "SELECT p.pool_id,f.address::bytea,p.pool_ref::bytea,coalesce(p.curve='stable',false)
            FROM market.pools p JOIN network.chains ch USING(chain_no)
            JOIN dex.variants v ON v.variant_id=p.variant_id
            JOIN dex.protocols pr ON pr.protocol_id=v.protocol_id
            JOIN dex.contracts f ON f.deployment_id=p.deployment_id AND f.role='factory'
            LEFT JOIN market.pool_fees pf ON pf.pool_id=p.pool_id
            WHERE ch.caip2=$1 AND pr.slug='aerodrome' AND p.family='reserve' AND p.fee_ppb IS NULL
              AND p.pool_id>$2 AND (pf.observed_at IS NULL OR
                 pf.observed_at < timestamptz 'epoch' + $3::bigint * interval '1 ms')
            ORDER BY p.pool_id LIMIT $4",
        )
        .bind(chain)
        .bind(after)
        .bind(now_ms - i64::from(max_age_s) * 1000)
        .bind(batch)
        .fetch_all(&self.pool)
        .await?;
        let mut ids = Vec::with_capacity(rows.len());
        let mut calls = Vec::with_capacity(rows.len());
        for (id, factory, pool, stable) in rows {
            ids.push(id);
            calls.push(call(
                factory.try_into().map_err(|_| Error::InvalidConfig)?,
                pool.try_into().map_err(|_| Error::InvalidConfig)?,
                stable,
            ));
        }
        let answers = if calls.is_empty() {
            Vec::new()
        } else {
            read(calls).await?
        };
        if ids.len() != answers.len() {
            return Err(Error::InvalidConfig);
        }
        let cursor = ids.last().copied().unwrap_or(0);
        let taken = ids.len();
        let (pools, fees): (Vec<i64>, Vec<i64>) = ids
            .into_iter()
            .zip(answers)
            .filter_map(|(id, word)| Some((id, ppb(word)?)))
            .unzip();
        self.complete(job,async |conn| {
            if !pools.is_empty(){
                sqlx::query("INSERT INTO market.pool_fees(pool_id,fee_ppb,observed_at)
                    SELECT id,fee,timestamptz 'epoch'+$3::bigint * interval '1 ms'
                    FROM unnest($1::bigint[],$2::bigint[]) AS x(id,fee)
                    ON CONFLICT(pool_id) DO UPDATE SET fee_ppb=excluded.fee_ppb,observed_at=excluded.observed_at
                    WHERE market.pool_fees.observed_at<=excluded.observed_at")
                    .bind(&pools).bind(&fees).bind(now_ms).execute(conn).await?;
            }
            Ok(FeePage{cursor,taken,stored:fees.len()})
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn typescript_factory_calls_and_fee_rows() {
        let input: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/fees.json")).unwrap();
        for (i, stable) in [true, false].into_iter().enumerate() {
            let actual = call([0xaa; 20], [0xbb; 20], stable);
            let hex = |bytes: &[u8]| {
                format!(
                    "0x{}",
                    bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
                )
            };
            assert_eq!(
                input["calls"][i],
                json!({"target":hex(&actual.factory),"callData":hex(&actual.data)})
            );
        }
        let rows: Vec<_> = input["words"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .filter_map(|(i, v)| {
                let answer = v.as_str().map(|s| {
                    std::array::from_fn(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap())
                });
                let fee = ppb(answer)?;
                Some(json!({"poolId":(i+1).to_string(),"feePpb":fee.to_string()}))
            })
            .collect();
        assert_eq!(json!(rows), input["fees"]);
    }
}
