import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

const ME = "nullif(current_setting('app.principal_id', true), '')::uuid";

// What each open holding is worth now: the two token amounts its liquidity covers at the pool's price, and their USD
// value only when every priced amount had a price. One row per holding; the worker replaces it as the pool or a price moves.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE portfolio.valuations (                             -- worker; a cache rebuilt from the stored pool state
  holding_id   uuid PRIMARY KEY,
  principal_id uuid NOT NULL,
  amount0      types.uint256 NOT NULL,                        -- base units of the pool's token0 the liquidity covers
  amount1      types.uint256 NOT NULL,
  pool_tick    integer NOT NULL,                              -- the tick it was read at, so a reader finds the edge
  in_range     boolean NOT NULL,
  value_usd    numeric,                                       -- NULL unless value_state is exact or stale
  value_state  text NOT NULL CHECK (value_state IN ('exact', 'stale', 'unavailable')),
  block_number bigint NOT NULL,                               -- the pool state's block
  as_of        timestamptz NOT NULL,
  FOREIGN KEY (holding_id, principal_id) REFERENCES portfolio.holdings (id, principal_id),
  CHECK ((value_state = 'unavailable') = (value_usd IS NULL))
);
CREATE INDEX ON portfolio.valuations (principal_id);

ALTER TABLE portfolio.valuations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_all ON portfolio.valuations TO worker USING (true) WITH CHECK (true);
CREATE POLICY own ON portfolio.valuations FOR SELECT TO api USING (principal_id = ${ME});
GRANT SELECT ON portfolio.valuations TO api;
GRANT SELECT, INSERT, UPDATE, DELETE ON portfolio.valuations TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE portfolio.valuations;');
}

export default { up, down } satisfies Migration;
