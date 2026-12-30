-- Only cards with this base token use the sample. Advance even on an empty final page.
WITH due AS MATERIALIZED (
 SELECT token_id,after_pool FROM asset.supply_due
 WHERE chain_no=$1 AND after_pool IS NOT NULL ORDER BY observed_at,token_id
 LIMIT 1 FOR UPDATE SKIP LOCKED
), page AS MATERIALIZED (
 SELECT p.pool_id,d.token_id FROM due d CROSS JOIN LATERAL (
   (SELECT pool_id FROM market.pool_due WHERE token0_id=d.token_id AND pool_id>d.after_pool
    ORDER BY pool_id LIMIT $2)
   UNION ALL
   (SELECT pool_id FROM market.pool_due WHERE token1_id=d.token_id AND pool_id>d.after_pool
    ORDER BY pool_id LIMIT $2)
   ORDER BY pool_id LIMIT $2
 ) p
), marked AS (
 UPDATE market.pool_due q SET card_at=now()
 FROM page p JOIN market.pool_cards c USING(pool_id)
 WHERE q.pool_id=p.pool_id AND c.base_token_id=p.token_id
), moved AS (
 UPDATE asset.supply_due q SET after_pool=(SELECT CASE WHEN count(*)=$2 THEN max(pool_id) END FROM page)
 FROM due d WHERE d.token_id=q.token_id RETURNING 1
)
SELECT EXISTS(SELECT FROM moved)
