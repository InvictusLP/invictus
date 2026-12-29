-- The checkpoint revision fences the head, including an intentional rewind.
WITH advanced AS (
  UPDATE network.checkpoints SET cursor_block=$3,cursor_hash=$4,revision=revision+1,updated_at=clock_timestamp()
  WHERE chain_no=$1 AND dataset='swaps' AND scope='' AND revision=$2 RETURNING revision
), head AS (
  INSERT INTO network.heads AS h(chain_no,latest_block,latest_time)
  SELECT $1,$3,coalesce(timestamptz 'epoch'+$5::bigint*interval '1 millisecond',
    (SELECT block_time FROM market.swaps WHERE chain_no=$1 AND block_number=$3 AND block_hash=$4 LIMIT 1))
  FROM advanced
  ON CONFLICT(chain_no) DO UPDATE SET latest_block=excluded.latest_block,latest_time=excluded.latest_time,
    updated_at=clock_timestamp()
  WHERE h.latest_block IS DISTINCT FROM excluded.latest_block OR
    (excluded.latest_time IS NOT NULL AND h.latest_time IS DISTINCT FROM excluded.latest_time)
)
SELECT revision::bigint FROM advanced
