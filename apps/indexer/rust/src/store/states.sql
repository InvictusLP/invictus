INSERT INTO market.pool_state(pool_id,block_number,block_time,reserve0,reserve1,sqrt_price,tick,liquidity,
 active_bin_id,fee_ppb,extra,revision)
SELECT pool_id,block_number,block_time,reserve0,reserve1,sqrt_price,tick,liquidity,active_bin_id,fee_ppb,extra,revision
FROM jsonb_array_elements($1::jsonb) j
CROSS JOIN LATERAL jsonb_populate_record(NULL::market.pool_state,
 j||jsonb_build_object('block_time',timestamptz 'epoch'+(j->>'ms')::bigint*interval '1 millisecond')) s
ON CONFLICT(pool_id) DO UPDATE SET block_number=excluded.block_number,block_time=excluded.block_time,
 reserve0=coalesce(excluded.reserve0,CASE WHEN EXISTS(SELECT FROM market.pool_due q
   WHERE q.pool_id=excluded.pool_id AND q.balance_block IS NOT NULL AND q.balance_at>now()) THEN market.pool_state.reserve0 END),
 reserve1=coalesce(excluded.reserve1,CASE WHEN EXISTS(SELECT FROM market.pool_due q
   WHERE q.pool_id=excluded.pool_id AND q.balance_block IS NOT NULL AND q.balance_at>now()) THEN market.pool_state.reserve1 END),sqrt_price=excluded.sqrt_price,tick=excluded.tick,
 liquidity=excluded.liquidity,active_bin_id=excluded.active_bin_id,fee_ppb=excluded.fee_ppb,extra=excluded.extra,revision=excluded.revision
WHERE market.pool_state.revision < excluded.revision
