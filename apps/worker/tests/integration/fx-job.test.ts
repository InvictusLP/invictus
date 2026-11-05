import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFx } from '../../src/jobs/fx.ts';
import type { Queues } from '../../src/queues.ts';
import { settingDefaults } from '../../src/settings.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const body = JSON.stringify({
  result: 'success',
  base_code: 'USD',
  time_last_update_unix: 1_793_836_951,
  rates: { EUR: 0.889912, IDR: 18132.167129 },
});

describe('fx job', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  it('run twice leaves one unchanged row per currency', async () => {
    const onReport = vi.fn();
    const job = createFx({
      db: stack.as('worker'),
      queues: { schedule: vi.fn() } as unknown as Queues,
      fetchDeps: {
        now: () => 1_793_900_000,
        fetch: async () => ({ status: 200, retryAfterS: undefined, body: new TextEncoder().encode(body) }),
      },
      settings: () => settingDefaults['worker.fx'],
      onReport,
    });
    const rows = () =>
      sql<{ currency: string; rate: string; observed_at: Date }>`
        SELECT currency, rate::text, observed_at FROM asset.fiat_rates ORDER BY currency`.execute(stack.owner);

    await job.handler({ hour: 0 }, { signal: new AbortController().signal, attempt: 1 });
    const first = (await rows()).rows;
    await job.handler({ hour: 0 }, { signal: new AbortController().signal, attempt: 1 });
    expect((await rows()).rows).toEqual(first);
    expect(first.map((r) => [r.currency, r.rate])).toEqual([
      ['EUR', '0.889912'],
      ['IDR', '18132.167129'],
    ]);
    expect(onReport).toHaveBeenCalledTimes(2);
  });
});
