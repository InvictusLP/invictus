// Writes the chains, protocols, variants, deployments and contracts the configuration names into the database, and
// retires the deployments it no longer enables. Idempotent; run it after the migrations and again after a change of
// the configuration. It writes tables the indexer's own role cannot, so it needs the owner's connection:
//
//   INVICTUS_ENV=local DATABASE_URL=postgres://postgres@127.0.0.1:5442/invictus pnpm --filter @invictus/indexer seed

import type { DB } from '@invictus/db';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import config from '../config.ts';
import { solanaRegistrySeed } from '../src/chains/solana/program-seed.ts';
import { buildRegistry } from '../src/engine/registry.ts';
import { retireRemoved, seedRegistry } from '../src/engine/store/seed.ts';
import { loadEnv } from '../src/env.ts';

const { DATABASE_URL } = loadEnv();
if (DATABASE_URL === undefined) throw new Error('DATABASE_URL is required');
const registry = buildRegistry(config);
const db = new Kysely<DB>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: DATABASE_URL, max: 1 }) }),
});
try {
  await seedRegistry(db, registry, solanaRegistrySeed);
  const retired = await retireRemoved(db, registry, solanaRegistrySeed);
  process.stdout.write(
    `${JSON.stringify({ chains: registry.chains.length + solanaRegistrySeed.chains.length, pairs: registry.pairs.length + solanaRegistrySeed.deployments.length, retired })}\n`,
  );
} finally {
  await db.destroy();
}
