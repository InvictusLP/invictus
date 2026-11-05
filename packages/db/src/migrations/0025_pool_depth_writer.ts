import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// market.pool_depth is the indexer's: it folds the liquidity of a pool from the Mint and Burn events it already reads,
// so the distribution moves with the blocks and a reorg can undo it. `pool_depth_changes` holds those events for the
// blocks a reorg can still reach (the indexer prunes it); undoing a block applies its changes in reverse. A
// distribution too large for its column is stored as `unavailable` with no points, never cut.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
REVOKE INSERT, UPDATE ON market.pool_depth FROM worker;
GRANT INSERT, UPDATE, DELETE ON market.pool_depth TO indexer;

ALTER TABLE market.pool_depth
  ADD COLUMN state text NOT NULL DEFAULT 'exact',
  ADD COLUMN reason text,
  ADD CONSTRAINT pool_depth_state CHECK (state IN ('exact', 'unavailable')) NOT VALID,
  ADD CONSTRAINT pool_depth_unavailable CHECK ((state = 'unavailable') = (reason IS NOT NULL)
    AND (state = 'exact' OR points = '[]'::jsonb)) NOT VALID;

CREATE TABLE market.pool_depth_changes (                        -- indexer; the blocks a reorg can reach
  pool_id         bigint NOT NULL,
  chain_no        smallint NOT NULL,
  block_number    bigint NOT NULL,
  event_index     integer NOT NULL,
  tick_lower      integer NOT NULL,
  tick_upper      integer NOT NULL CHECK (tick_upper > tick_lower),
  liquidity_delta types.int256 NOT NULL CHECK (liquidity_delta <> 0),
  PRIMARY KEY (pool_id, block_number, event_index),
  FOREIGN KEY (pool_id, chain_no) REFERENCES market.pools (pool_id, chain_no)
);
CREATE INDEX ON market.pool_depth_changes (chain_no, block_number);  -- reorg rollback and pruning by block
GRANT SELECT, INSERT, DELETE ON market.pool_depth_changes TO indexer;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
DROP TABLE market.pool_depth_changes;
ALTER TABLE market.pool_depth DROP CONSTRAINT pool_depth_unavailable, DROP CONSTRAINT pool_depth_state,
  DROP COLUMN reason, DROP COLUMN state;
REVOKE INSERT, UPDATE, DELETE ON market.pool_depth FROM indexer;
GRANT INSERT, UPDATE ON market.pool_depth TO worker;
`,
  );
}

export default { up, down } satisfies Migration;
