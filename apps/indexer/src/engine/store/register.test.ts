import { createChainId } from '@invictus/core';
import { type DB, registerPools } from '@invictus/db';
import type { Kysely } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import type { RegisteredPool } from '../indexing/context.ts';
import { type Deployments, registerCreated } from './register.ts';

vi.mock('@invictus/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@invictus/db')>()),
  registerPools: vi.fn<typeof registerPools>(async (_db, _chainNo, _vm, pools) => ({
    inserted: pools.length,
    unpairable: [],
  })),
}));

const chain = createChainId('eip155:4663');
const EMITTER = '0x00000000000000000000000000000000000000f1';
const POOL = '0x00000000000000000000000000000000000000a1';
const deployment = {
  id: 1,
  variantId: 1,
  vm: 'evm',
  poolModel: 'contract',
  protocol: 'x',
  variant: 'v1',
  slug: 'x-v1',
};
const created = (pair: string): RegisteredPool => ({
  pool: POOL,
  info: {
    token0: { kind: 'address', value: `0x${'11'.repeat(20)}` },
    token1: { kind: 'address', value: `0x${'22'.repeat(20)}` },
    feePpb: 3_000_000n,
    tickSpacing: 60,
  },
  event: { emitter: EMITTER, pair, block: 5, timeMs: 0 } as RegisteredPool['event'],
});
// Every refusal happens before the store is touched, so no database is needed.
const run = (deployments: Deployments, ...pools: RegisteredPool[]) =>
  registerCreated({} as Kysely<DB>, chain, 7, deployments, pools);

describe('registering created pools', () => {
  it('passes the standard and address for each currency to the store', async () => {
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    const pool = created('x/v1');
    const native = { kind: 'native' } as const;
    vi.mocked(registerPools).mockClear();

    await run(
      ticks,
      { ...pool, info: { ...pool.info, token0: native } },
      { ...pool, info: { ...pool.info, token1: native } },
      pool,
    );

    expect(vi.mocked(registerPools).mock.calls[0]?.[3]).toEqual([
      expect.objectContaining({
        token0: null,
        standard0: null,
        token1: Buffer.from('22'.repeat(20), 'hex'),
        standard1: 'erc20',
      }),
      expect.objectContaining({
        token0: Buffer.from('11'.repeat(20), 'hex'),
        standard0: 'erc20',
        token1: null,
        standard1: null,
      }),
      expect.objectContaining({
        token0: Buffer.from('11'.repeat(20), 'hex'),
        standard0: 'erc20',
        token1: Buffer.from('22'.repeat(20), 'hex'),
        standard1: 'erc20',
      }),
    ]);
  });

  it('refuses an emitter that is no deployment contract', async () => {
    expect(await run(new Map(), created('x/v1'))).toEqual({
      registered: 0,
      refused: [{ pool: POOL, reason: 'unknown_emitter' }],
    });
  });

  it('refuses a deployment of a grid that registers through its own variant', async () => {
    const ranged = new Map([[EMITTER, { ...deployment, family: 'ranged' }]]);
    expect(await run(ranged, created('x/v1'))).toMatchObject({
      registered: 0,
      refused: [{ reason: 'unsupported_family' }],
    });
  });

  it('refuses a pool whose grid does not match its family: a reserve pool has no tick spacing and a tick pool has one', async () => {
    const reserve = new Map([[EMITTER, { ...deployment, family: 'reserve' }]]);
    expect(await run(reserve, created('x/v1'))).toMatchObject({
      registered: 0,
      refused: [{ reason: 'grid_mismatch' }],
    });
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    const spaceless = { ...created('x/v1'), info: { ...created('x/v1').info, tickSpacing: null } };
    expect(await run(ticks, spaceless)).toMatchObject({ registered: 0, refused: [{ reason: 'grid_mismatch' }] });
  });

  it('refuses a bin pool without a step and a tick pool with one that is a bin pool', async () => {
    const bins = new Map([[EMITTER, { ...deployment, family: 'bin' }]]);
    const stepless = { ...created('x/v1'), info: { ...created('x/v1').info, tickSpacing: null } };
    expect(await run(bins, stepless)).toMatchObject({ registered: 0, refused: [{ reason: 'grid_mismatch' }] });
    // A step beside a tick spacing is no pool of either grid.
    expect(await run(bins, { ...stepless, info: { ...stepless.info, tickSpacing: 60, binStep: 25 } })).toMatchObject({
      registered: 0,
      refused: [{ reason: 'grid_mismatch' }],
    });
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    expect(await run(ticks, { ...created('x/v1'), info: { ...created('x/v1').info, binStep: 25 } })).toMatchObject({
      registered: 0,
      refused: [{ reason: 'grid_mismatch' }],
    });
  });

  it('registers an oracle pool with no grid and refuses one that has a spacing or a step', async () => {
    const oracle = new Map([[EMITTER, { ...deployment, family: 'oracle' }]]);
    const gridless = { ...created('x/v1'), info: { ...created('x/v1').info, tickSpacing: null, feePpb: null } };
    expect(await run(oracle, gridless)).toMatchObject({ registered: 1, refused: [] });
    expect(await run(oracle, created('x/v1'))).toMatchObject({ registered: 0, refused: [{ reason: 'grid_mismatch' }] });
    expect(await run(oracle, { ...gridless, info: { ...gridless.info, binStep: 25 } })).toMatchObject({
      registered: 0,
      refused: [{ reason: 'grid_mismatch' }],
    });
  });

  it('refuses an event whose pair names another variant than the emitter belongs to', async () => {
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    expect(await run(ticks, created('x/v2'))).toMatchObject({
      registered: 0,
      refused: [{ reason: 'unknown_emitter' }],
    });
  });
});
