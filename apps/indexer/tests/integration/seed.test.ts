import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { solanaChain } from '@invictus/chains';
import { meteora, raydium } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import config from '../../config.ts';
import { solanaRegistrySeed } from '../../src/chains/solana/program-seed.ts';
import { loadSolanaDeployments } from '../../src/chains/solana/register.ts';
import { buildRegistry, selectChains } from '../../src/engine/registry.ts';
import { loadDeployments } from '../../src/engine/store/register.ts';
import { retireRemoved, seedRegistry } from '../../src/engine/store/seed.ts';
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

  it.each(['v3', 'v4'])('rejects multiple %s emitters before inserting any seed data', async (name) => {
    const pair = registry.pairs.find((entry) => entry.protocol === 'uniswap' && entry.variant.name === name);
    if (pair === undefined) throw new Error(`missing uniswap/${name}`);
    const invalid = {
      ...registry,
      pairs: [
        ...registry.pairs,
        {
          ...pair,
          variant: {
            ...pair.variant,
            deployments: [
              ...pair.variant.deployments,
              { chain: pair.chain.id, role: 'additional', address: `0x${'ab'.repeat(20)}` },
            ],
          },
        },
      ],
    };
    const before = await counts();
    await expect(seedRegistry(database.owner, invalid)).rejects.toThrow('multiple emitting addresses');
    expect(await counts()).toBe(before);
  });

  it('adds what the enabled pairs name, once, so the indexer finds the factory that announces pools', async () => {
    await Promise.all([seedRegistry(database.owner, registry), seedRegistry(database.owner, registry)]);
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

  it('retires a deployment the configuration no longer enables and keeps its rows', async () => {
    const [first, ...rest] = registry.pairs;
    if (first === undefined) throw new Error('no pairs');
    const slug = `${first.protocol}-${first.variant.name}`;
    const status = async () =>
      (
        await sql<{ status: string }>`
          SELECT d.status FROM dex.deployments d JOIN network.chains c USING (chain_no)
          WHERE c.caip2 = ${first.chain.id} AND d.slug = ${slug}`.execute(database.owner)
      ).rows[0]?.status;
    // Other tests of this database left deployments of chains this registry does not name.
    await retireRemoved(database.owner, registry);
    expect(await retireRemoved(database.owner, registry)).toBe(0);
    const before = await counts();
    expect(await retireRemoved(database.owner, { ...registry, pairs: rest })).toBe(1);
    expect(await status()).toBe('retired');
    expect(await counts()).toBe(before);
    expect(await retireRemoved(database.owner, { ...registry, pairs: rest })).toBe(0);
  }, 120_000);

  it('seeds all Solana programs through the CLI and excludes retired programs from registration', async () => {
    const run = promisify(execFile);
    const seed = () =>
      run('node', ['scripts/seed.ts'], {
        env: { ...process.env, INVICTUS_ENV: 'local', DATABASE_URL: database.url },
      });
    const first = await seed();
    expect(JSON.parse(first.stdout)).toMatchObject({ chains: 7, pairs: buildRegistry(config).pairs.length + 4 });
    const countsAfterFirst = await counts();
    const second = await seed();
    expect(JSON.parse(second.stdout)).toMatchObject({ retired: 0 });
    expect(await counts()).toBe(countsAfterFirst);

    const {
      rows: [chain],
    } = await sql<{ chain_no: number; vm: string; slug: string; enabled: boolean }>`
      SELECT chain_no, vm, slug, enabled FROM network.chains WHERE caip2 = ${solanaChain.id}
    `.execute(database.owner);
    if (chain === undefined) throw new Error('missing Solana chain');
    expect(chain).toMatchObject({ vm: 'svm', slug: 'solana', enabled: false });
    const getPrograms = () => loadSolanaDeployments(database.indexer, chain.chain_no);
    const programs = await getPrograms();
    expect([...programs.entries()].map(([address, row]) => [address, row.family, row.poolModel]).sort()).toEqual(
      [
        [meteora.dlmmProgram.address, 'bin', 'account'],
        [meteora.dammV2Program.address, 'ranged', 'account'],
        [raydium.raydiumPrograms[0].address, 'reserve', 'account'],
        [raydium.raydiumPrograms[1].address, 'tick', 'account'],
      ].sort(),
    );

    const withoutDlmm = {
      ...solanaRegistrySeed,
      deployments: solanaRegistrySeed.deployments.filter((row) => row.variant !== 'dlmm'),
    };
    expect(await retireRemoved(database.owner, buildRegistry(config), withoutDlmm)).toBe(1);
    expect(await retireRemoved(database.owner, buildRegistry(config), withoutDlmm)).toBe(0);
    expect((await getPrograms()).has(meteora.dlmmProgram.address)).toBe(false);
    expect(await counts()).toBe(countsAfterFirst);
  }, 120_000);
});
