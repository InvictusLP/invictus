INSERT INTO asset.risks(token_id,source,verdict,buy_tax_bps,sell_tax_bps,findings,checked_at,attempts,retry_at)
SELECT "tokenId",source,verdict,"buyTaxBps","sellTaxBps",findings,
       timestamptz 'epoch' + "checkedAt"*interval '1 ms',attempts,timestamptz 'epoch' + "retryAt"*interval '1 ms'
FROM jsonb_to_recordset($1::text::jsonb) AS x("tokenId" bigint,source text,verdict text,"buyTaxBps" integer,
     "sellTaxBps" integer,findings jsonb,"checkedAt" bigint,attempts smallint,"retryAt" bigint)
ON CONFLICT(token_id,source) DO UPDATE SET verdict=excluded.verdict,buy_tax_bps=excluded.buy_tax_bps,
  sell_tax_bps=excluded.sell_tax_bps,findings=excluded.findings,checked_at=excluded.checked_at,
  attempts=excluded.attempts,retry_at=excluded.retry_at
WHERE asset.risks.checked_at<=excluded.checked_at
