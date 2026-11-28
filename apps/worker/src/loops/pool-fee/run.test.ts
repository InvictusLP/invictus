import type { PoolFee, PoolFeeTarget } from '@invictus/db';
import { describe, expect, it } from 'vitest';
import { type PoolFeeDeps, readPoolFeesOnce } from './run.ts';

const NOW = 1_800_000_000_000;
const target = (id: number): PoolFeeTarget => ({ pool_id: String(id), factory: 'aa', pool: 'bb', stable: false });

const fake = (ids: number[], answers: Record<number, bigint | undefined>) => {
  const written: { fees: PoolFee[]; at: Date }[] = [];
  const asked: { after: string; staleBefore: Date; limit: number }[] = [];
  const deps = (over: Partial<PoolFeeDeps> = {}): PoolFeeDeps => ({
    chain: 'eip155:8453',
    settings: { batch: 10, max_age_s: 3_600 },
    now: () => NOW,
    cursor: '0',
    next: async (after, staleBefore, limit) => {
      asked.push({ after, staleBefore, limit });
      return ids
        .filter((id) => id > Number(after))
        .slice(0, limit)
        .map(target);
    },
    read: async (targets) => targets.map((t) => answers[Number(t.pool_id)]),
    write: async (fees, at) => {
      written.push({ fees: [...fees], at });
    },
    ...over,
  });
  return { written, asked, deps };
};

describe('reading the fee of Solidly pools', () => {
  it('stores each answer in parts per billion and counts the pools that gave none', async () => {
    const chain = fake([1, 2, 3], { 1: 30n, 2: 5n });
    const report = await readPoolFeesOnce(chain.deps());
    expect(chain.written).toEqual([
      {
        fees: [
          { poolId: '1', feePpb: '3000000' },
          { poolId: '2', feePpb: '500000' },
        ],
        at: new Date(NOW),
      },
    ]);
    expect(report).toEqual({ chain: 'eip155:8453', taken: 3, stored: 2, unreadable: 1, cursor: '3' });
  });

  it('asks only for pools whose fee is missing or older than the allowed age, after the cursor', async () => {
    const chain = fake([1, 2, 3], {});
    await readPoolFeesOnce(chain.deps({ cursor: '2' }));
    expect(chain.asked).toEqual([{ after: '2', staleBefore: new Date(NOW - 3_600_000), limit: 10 }]);
  });

  it('starts over when no pool is due, and reads nothing', async () => {
    let reads = 0;
    const chain = fake([], {});
    const report = await readPoolFeesOnce(
      chain.deps({
        read: async () => {
          reads++;
          return [];
        },
      }),
    );
    expect(reads).toBe(0);
    expect(report).toMatchObject({ taken: 0, cursor: '0' });
  });
});
