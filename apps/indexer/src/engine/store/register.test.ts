import { createChainId } from '@invictus/core';
import type { DB } from '@invictus/db';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import type { RegisteredPool } from '../indexing/context.ts';
import { type Deployments, registerCreated } from './register.ts';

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
  info: { token0: `0x${'11'.repeat(20)}`, token1: `0x${'22'.repeat(20)}`, feePpb: 3_000_000n, tickSpacing: 60 },
  event: { emitter: EMITTER, pair, block: 5, timeMs: 0 } as RegisteredPool['event'],
});
// Every refusal happens before the store is touched, so no database is needed.
const run = (deployments: Deployments, ...pools: RegisteredPool[]) =>
  registerCreated({} as Kysely<DB>, chain, 7, deployments, pools);

describe('registering created pools', () => {
  it('refuses an emitter that is no deployment contract', async () => {
    expect(await run(new Map(), created('x/v1'))).toEqual({
      registered: 0,
      refused: [{ pool: POOL, reason: 'unknown_emitter' }],
    });
  });

  it('refuses a deployment of another grid than ticks: it registers through its own variant', async () => {
    const bins = new Map([[EMITTER, { ...deployment, family: 'bin' }]]);
    expect(await run(bins, created('x/v1'))).toMatchObject({
      registered: 0,
      refused: [{ reason: 'unsupported_family' }],
    });
  });

  it('refuses an event whose pair names another variant than the emitter belongs to', async () => {
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    expect(await run(ticks, created('x/v2'))).toMatchObject({
      registered: 0,
      refused: [{ reason: 'unknown_emitter' }],
    });
  });

  it('refuses a native currency, which has no token identity', async () => {
    const ticks = new Map([[EMITTER, { ...deployment, family: 'tick' }]]);
    const native = created('x/v1');
    const result = await run(ticks, { ...native, info: { ...native.info, token0: `0x${'00'.repeat(20)}` } });
    expect(result.registered).toBe(0);
    expect(result.refused).toHaveLength(1);
  });
});
