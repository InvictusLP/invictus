-- Pools whose card may still show a figure from before the check. The session names the chain and what the last check
-- printed: SET handover.chain = '<chain_no>'; SET handover.checked = '<checked>'.
-- A price moves a waiting pool's deadline past the check, so a card last written before the check that differs from its
-- windows counts too. The card's own date cannot tell: it is that of its sources, not of the write.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM market.pool_due WHERE chain_no=current_setting('handover.chain')::smallint) THEN
    RAISE EXCEPTION 'chain % has no pools',current_setting('handover.chain');
  END IF;
END $$;
WITH checked AS (
 SELECT split_part(v,'/',1)::timestamptz AS at,(split_part(v,'/',2)::bigint & 4294967295)::text::xid AS next
 FROM current_setting('handover.checked') v
)
SELECT count(*)::int AS waiting FROM checked k CROSS JOIN market.pool_due q
LEFT JOIN market.pool_cards c USING(pool_id)
LEFT JOIN market.pool_windows h ON h.pool_id=q.pool_id AND h.timeframe='1h'
LEFT JOIN market.pool_windows d ON d.pool_id=q.pool_id AND d.timeframe='1d'
WHERE q.chain_no=current_setting('handover.chain')::smallint AND q.card_at<=now()
  AND (q.card_at<=k.at OR age(c.xmin)>age(k.next)
    AND (c.volume_1h_usd,c.tvl_usd,c.fee_apr_1d) IS DISTINCT FROM (h.volume_usd,h.tvl_usd,d.fee_apr));
