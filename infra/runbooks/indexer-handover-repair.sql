-- Run as the indexer role while no indexer runs for the chain. The session names it: SET handover.chain = '<chain_no>'.
-- A rebuild replaces the minutes that still have swaps. It does not remove a minute that lost all of them.
-- Retention drops whole chunks, so a minute from the oldest kept chunk on still has every swap it ever will. An older
-- minute is left alone: its swaps expired. A chunk wholly past retention does not count, because a late write to any
-- chain can create one again.
-- One statement, so it repairs the whole chain or nothing. The role's own limit of 30 seconds is too short for it.
SET statement_timeout = '30min';
DO $$
DECLARE
  chain smallint := current_setting('handover.chain')::smallint;
  gone record;
  removed bigint := 0;
  pools bigint;
BEGIN
  FOR gone IN
    SELECT m.pool_id,m.starts_at FROM market.pool_due q
    JOIN market.swap_minutes m ON m.pool_id=q.pool_id AND m.starts_at>=(SELECT min(range_start) FROM timescaledb_information.chunks
      WHERE hypertable_schema='market' AND hypertable_name='swaps' AND range_end>now()-interval '30 days')
    WHERE q.chain_no=chain AND NOT EXISTS (
      SELECT FROM market.swaps s WHERE s.pool_id=m.pool_id AND s.block_time>=m.starts_at
        AND s.block_time<m.starts_at+interval '1 minute')
  LOOP
    DELETE FROM market.swap_minutes WHERE pool_id=gone.pool_id AND starts_at=gone.starts_at;
    removed := removed+1;
  END LOOP;
  UPDATE market.pool_due SET rebuild_from_at='-infinity',window_at=now() WHERE chain_no=chain;
  GET DIAGNOSTICS pools = ROW_COUNT;
  IF pools=0 THEN
    RAISE EXCEPTION 'chain % has no pools, nothing was repaired',chain;
  END IF;
  RAISE NOTICE 'chain %: % empty minutes removed, % pools owe a rebuild',chain,removed,pools;
END $$;
