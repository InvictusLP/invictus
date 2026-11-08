import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { buildRegistry, selectChains } from '../../src/engine/registry.ts';
import { loadDeployments } from '../../src/engine/store/register.ts';
import { seedRegistry } from '../../src/engine/store/seed.ts';
import { createTestDatabase, type TestDatabase } from './database.ts';

describe('seeding the registry from the configuration', () => {
  let database: TestDatabase;
  const registry = selectChains(buildRegistry(config), ['eip155:1', 'eip155:56']);
  const counts = async () =>
    (
      await sql<{ n: string }>`
        SELECT (SELECT count(*) FROM network.chains) || '/' || (SELECT count(*) FROM dex.variants) || '/' ||
          (SELECT count(*) FROM dex.deployments) || '/' || (SELECT count(*) FROM dex.contracts) AS n`.execute(
        database.owner,
      )
    ).rows[0]?.n;

  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseUrl'), []);
  }, 120_000);
  afterAll(async () => {
    await database.close();
  });

  it('adds what the enabled pairs name, once, so the indexer finds the factory that announces pools', async () => {
    await seedRegistry(database.owner, registry);
    const first = await counts();
    await seedRegistry(database.owner, registry);
    expect(await counts()).toBe(first);

    const { rows } = await sql<{
      chain_no: number;
    }>`SELECT chain_no FROM network.chains WHERE caip2 = 'eip155:1'`.execute(database.owner);
    const deployments = await loadDeployments(database.indexer, rows[0]?.chain_no as number);
    const v3 = [...deployments.values()].find((entry) => entry.protocol === 'uniswap' && entry.variant === 'v3');
    expect(v3).toMatchObject({ family: 'tick', poolModel: 'contract', slug: 'uniswap-v3' });
    const v4 = [...deployments.values()].find((entry) => entry.protocol === 'uniswap' && entry.variant === 'v4');
    expect(v4).toMatchObject({ family: 'tick', poolModel: 'singleton' });
  }, 120_000);
});
