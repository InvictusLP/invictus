//! Each page changes two counts (chain and global), regardless of directory size.
use crate::intake::*;
use serde_json::{Value, json};

fn apply(total: &mut i32, facets: &mut Value, member: &Value, delta: i32) -> Result<(), Error> {
    if member.is_null() {
        return Ok(());
    }
    *total = total
        .checked_add(delta)
        .filter(|n| *n >= 0)
        .ok_or(Error::Storage)?;
    let adjust = |v: &mut Value| -> Result<(), Error> {
        let n = if v.is_null() {
            0
        } else {
            v.as_i64().ok_or(Error::Storage)?
        };
        *v = json!(
            n.checked_add(i64::from(delta))
                .filter(|n| *n >= 0)
                .ok_or(Error::Storage)?
        );
        Ok(())
    };
    if member["hooked"] == true {
        adjust(&mut facets["hooked"])?;
    }
    for key in ["protocols", "variants", "launchpads", "tags"] {
        for slug in member[key].as_array().ok_or(Error::Storage)? {
            if let Some(slug) = slug.as_str() {
                adjust(&mut facets[key][slug])?;
            }
        }
    }
    Ok(())
}

impl Intake {
    pub(in crate::intake) async fn cards(&self, chain: i16, batch: i32) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let advanced: bool = sqlx::query_scalar(include_str!("supply_page.sql"))
            .bind(chain)
            .bind(batch)
            .fetch_one(&mut *tx)
            .await?;
        if advanced {
            self.track_claim("token-prices", None)?;
        }
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT pool_id FROM market.pool_due WHERE chain_no=$1 AND card_at<=now()
            ORDER BY card_at,pool_id LIMIT $2 FOR UPDATE SKIP LOCKED",
        )
        .bind(chain)
        .bind(batch)
        .fetch_all(&mut *tx)
        .await?;
        if ids.is_empty() {
            tx.commit().await?;
            return Ok(());
        }
        sqlx::query(include_str!("cards.sql"))
            .bind(&ids)
            .execute(&mut *tx)
            .await?;
        let changes:Vec<(Option<String>,Option<String>)>=sqlx::query_as("WITH members AS (
          SELECT c.pool_id,CASE WHEN s.valid_until>now() THEN s.valid_until END AS expires,jsonb_build_object('protocols',jsonb_build_array(p.slug),'variants',jsonb_build_array(v.slug),
            'launchpads',jsonb_build_array(l.slug),'hooked',c.has_hook,'tags',c.tags) AS membership
          FROM market.pool_cards c LEFT JOIN asset.supply_due s ON s.token_id=c.base_token_id JOIN dex.protocols p USING(protocol_id) JOIN dex.variants v USING(variant_id)
          LEFT JOIN asset.launchpads l USING(launchpad_id) WHERE c.pool_id=ANY($1)
        ), changed AS MATERIALIZED (
          SELECT q.pool_id,q.membership AS old,m.membership AS new,m.expires
          FROM market.pool_due q LEFT JOIN members m USING(pool_id) WHERE q.pool_id=ANY($1)
        )
        UPDATE market.pool_due q SET membership=c.new,card_at=c.expires FROM changed c WHERE q.pool_id=c.pool_id
        RETURNING c.old::text,c.new::text").bind(&ids).fetch_all(&mut *tx).await?;
        let mut deltas = vec![];
        for (old, new) in changes {
            if old != new {
                for (raw, delta) in [(old, -1), (new, 1)] {
                    if let Some(raw) = raw {
                        deltas.push((
                            serde_json::from_str(&raw).map_err(|_| Error::Storage)?,
                            delta,
                        ));
                    }
                }
            }
        }
        if !deltas.is_empty() {
            // Serialize a first insert too, when no global row exists to lock.
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended('market.directory_counts',0))",
            )
            .execute(&mut *tx)
            .await?;
            for scope in [None, Some(chain)] {
                let old: Option<(i32, String)> = sqlx::query_as(
                    "SELECT total,facets::text FROM market.directory_counts
                    WHERE chain_no IS NOT DISTINCT FROM $1 AND tab='all'",
                )
                .bind(scope)
                .fetch_optional(&mut *tx)
                .await?;
                let (mut total, mut facets) = match old {
                    None => (
                        0,
                        json!({"hooked":0,"protocols":{},"variants":{},"launchpads":{},"tags":{}}),
                    ),
                    Some((n, raw)) => (n, serde_json::from_str(&raw).map_err(|_| Error::Storage)?),
                };
                for (member, delta) in &deltas {
                    apply(&mut total, &mut facets, member, *delta)?;
                }
                sqlx::query(
                    "INSERT INTO market.directory_counts(chain_no,tab,total,facets,as_of)
                    VALUES($1,'all',$2,$3::jsonb,now()) ON CONFLICT(chain_no,tab) DO UPDATE SET
                    total=excluded.total,facets=excluded.facets,as_of=excluded.as_of",
                )
                .bind(scope)
                .bind(total)
                .bind(facets.to_string())
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        if ids.len() >= batch as usize {
            self.track_claim("token-prices", None)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removed_pool_reverses_its_facets_once() {
        let m = json!({"hooked":true,"protocols":["uniswap"],"variants":["v3"],"tags":["new"],"launchpads":[null]});
        let (mut n, mut f) = (0, json!({}));
        apply(&mut n, &mut f, &m, 1).unwrap();
        assert_eq!(f["variants"]["v3"], 1);
        apply(&mut n, &mut f, &m, -1).unwrap();
        assert_eq!(
            (n, &f["hooked"], &f["tags"]["new"]),
            (0, &json!(0), &json!(0))
        );
        assert!(apply(&mut n, &mut f, &m, -1).is_err());
    }
}
