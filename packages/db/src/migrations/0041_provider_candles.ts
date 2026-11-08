import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { asMigrator } from './as-migrator.ts';

// A third party's bars before the pool's own coverage: prices only, in the pool's orientation. They have no volume and
// no trade count, which the candle tables of swaps require and, on their compressed hypertables, cannot be made to
// forget, so these bars have a table of their own and a missing figure is simply not a column. The worker is the only
// writer; a bar is kept until the pool's own coverage replaces it.
async function up(db: Kysely<unknown>): Promise<void> {
  await asMigrator(
    db,
    `
CREATE TABLE market.provider_candles (                          -- worker; 1h and 1d; replaced by own coverage
  pool_id    bigint NOT NULL REFERENCES market.pools,
  resolution text NOT NULL CHECK (resolution IN ('1h', '1d')),
  bucket     timestamptz NOT NULL,
  open       numeric NOT NULL,                                  -- token1 per token0, decimal-adjusted
  high       numeric NOT NULL,
  low        numeric NOT NULL,
  close      numeric NOT NULL,
  PRIMARY KEY (pool_id, resolution, bucket),
  CHECK (low <= open AND low <= close AND high >= open AND high >= close AND low >= 0)
);
GRANT SELECT ON market.provider_candles TO api, worker;
GRANT INSERT, UPDATE, DELETE ON market.provider_candles TO worker;
`,
  );
}

async function down(db: Kysely<unknown>): Promise<void> {
  await asMigrator(db, 'DROP TABLE market.provider_candles;');
}

export default { up, down } satisfies Migration;
