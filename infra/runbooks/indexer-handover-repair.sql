-- Run as the indexer role while no indexer runs for the chain. The session names it: SET handover.chain = '<chain_no>'.
-- A rebuild replaces the minutes that still have swaps. It does not remove a minute that lost all of them.
DO $$
DECLARE gone record;
BEGIN
  FOR gone IN
    SELECT m.pool_id,m.starts_at FROM market.pool_due q
    LEFT JOIN LATERAL (SELECT date_trunc('minute',min(block_time)) AS at FROM market.swaps WHERE pool_id=q.pool_id) oldest
      ON true
    JOIN market.swap_minutes m ON m.pool_id=q.pool_id AND m.starts_at>=coalesce(oldest.at,'-infinity')
    WHERE q.chain_no=current_setting('handover.chain')::smallint AND NOT EXISTS (
      SELECT FROM market.swaps s WHERE s.pool_id=m.pool_id AND s.block_time>=m.starts_at
        AND s.block_time<m.starts_at+interval '1 minute')
  LOOP
    DELETE FROM market.swap_minutes WHERE pool_id=gone.pool_id AND starts_at=gone.starts_at;
  END LOOP;
END $$;
UPDATE market.pool_due SET rebuild_from_at='-infinity',window_at=now()
WHERE chain_no=current_setting('handover.chain')::smallint;
