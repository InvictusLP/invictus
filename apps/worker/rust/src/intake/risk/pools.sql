INSERT INTO market.pool_risks AS previous(pool_id,source,locked_liquidity_pct,findings,checked_at,observed_at)
SELECT "poolId",source,"lockedLiquidityPct",findings,timestamptz 'epoch' + "checkedAt"*interval '1 ms',
       CASE WHEN NOT findings @> '{"transient":true}' THEN timestamptz 'epoch' + "checkedAt"*interval '1 ms' END
FROM jsonb_to_recordset($1::text::jsonb) AS x("poolId" bigint,source text,"lockedLiquidityPct" numeric,
     findings jsonb,"checkedAt" bigint)
ON CONFLICT(pool_id) DO UPDATE SET source=excluded.source,
  locked_liquidity_pct=CASE WHEN excluded.findings @> '{"transient":true}'
    THEN previous.locked_liquidity_pct ELSE excluded.locked_liquidity_pct END,
  observed_at=CASE WHEN excluded.findings @> '{"transient":true}'
    THEN coalesce(previous.observed_at,CASE WHEN NOT previous.findings @> '{"transient":true}' THEN previous.checked_at END)
    ELSE excluded.observed_at END,
  findings=excluded.findings,checked_at=excluded.checked_at
WHERE previous.checked_at<=excluded.checked_at
