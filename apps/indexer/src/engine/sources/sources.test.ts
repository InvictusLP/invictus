import { describe, expect, it } from 'vitest';
import { factory } from '../define.ts';
import { childAddress } from './factory.ts';
import { createRejected } from './rejected.ts';
import { createSnapshot } from './snapshot.ts';
import { type Candidate, createSources, type Verdict } from './verify.ts';

const entry = { pair: 'eip155:4663 uniswap/v3', source: 'Pool' };
const pool = '0x1111111111111111111111111111111111111111';
const lookalike = '0x2222222222222222222222222222222222222222';
const flaky = '0x3333333333333333333333333333333333333333';

function setup(verdicts: Record<string, Verdict>, batch = 1000) {
  const calls: string[][] = [];
  const candidate: Candidate = {
    entry,
    verify: async (addresses) => {
      calls.push([...addresses]);
      return addresses.map((address) => verdicts[address] ?? 'foreign');
    },
  };
  const snapshot = createSnapshot();
  const rejected = createRejected({ cap: 100, ttlMs: 1000 });
  let now = 0;
  const sources = createSources({
    snapshot,
    rejected,
    candidates: [candidate],
    batch,
    concurrency: 4,
    queue: 16,
    now: () => now,
  });
  return {
    calls,
    snapshot,
    rejected,
    sources,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('sources', () => {
  it('keeps a pool the factory vouches for and skips a lookalike', async () => {
    const { sources, snapshot, rejected, calls } = setup({ [pool]: 'ours' });
    const first = await sources.resolve([pool, lookalike]);
    expect(first.get(pool)).toBe('ours');
    expect(first.get(lookalike)).toBe('foreign');
    expect(snapshot.get(pool)).toEqual(entry);
    expect(rejected.has(lookalike, 0)).toBe(true);
    await sources.resolve([pool, lookalike]);
    expect(calls).toHaveLength(1);
  });

  it('verifies a foreign address again after its time is up', async () => {
    const { sources, calls, advance } = setup({});
    await sources.resolve([lookalike]);
    advance(1000);
    await sources.resolve([lookalike]);
    expect(calls).toHaveLength(2);
  });

  it('caches nothing for a call that did not answer', async () => {
    const { sources, calls, snapshot, rejected } = setup({ [flaky]: 'failed' });
    expect((await sources.resolve([flaky])).get(flaky)).toBe('failed');
    expect(snapshot.get(flaky)).toBeUndefined();
    expect(rejected.has(flaky, 0)).toBe(false);
    await sources.resolve([flaky]);
    expect(calls).toHaveLength(2);
  });

  it('asks the chain once for concurrent requests of one address', async () => {
    const { sources, calls } = setup({ [pool]: 'ours' });
    const [a, b] = await Promise.all([sources.resolve([pool]), sources.resolve([pool])]);
    expect(a.get(pool)).toBe('ours');
    expect(b.get(pool)).toBe('ours');
    expect(calls).toHaveLength(1);
  });

  it('splits unknown addresses into calls of at most the batch size', async () => {
    const many = Array.from({ length: 5 }, (_, i) => `0x${String(i + 1).repeat(40)}`);
    const { sources, calls } = setup({}, 2);
    await sources.resolve(many);
    expect(calls.map((call) => call.length)).toEqual([2, 2, 1]);
  });

  it('tries the next candidate for what the first does not own', async () => {
    const snapshot = createSnapshot();
    const second = { pair: 'eip155:4663 other/v3', source: 'Pool' };
    const sources = createSources({
      snapshot,
      rejected: createRejected({ cap: 10, ttlMs: 10 }),
      candidates: [
        { entry, verify: async (a) => a.map((): Verdict => 'foreign') },
        { entry: second, verify: async (a) => a.map((): Verdict => 'ours') },
      ],
      batch: 10,
      concurrency: 1,
      queue: 4,
      now: () => 0,
    });
    await sources.resolve([pool]);
    expect(snapshot.get(pool)).toEqual(second);
  });

  it('throws and caches nothing when the chain cannot be asked', async () => {
    const snapshot = createSnapshot();
    const rejected = createRejected({ cap: 10, ttlMs: 10 });
    const sources = createSources({
      snapshot,
      rejected,
      candidates: [
        {
          entry,
          verify: async () => {
            throw new Error('down');
          },
        },
      ],
      batch: 10,
      concurrency: 1,
      queue: 4,
      now: () => 0,
    });
    await expect(sources.resolve([pool])).rejects.toThrow('down');
    expect(rejected.size()).toBe(0);
    await expect(sources.resolve([pool])).rejects.toThrow('down');
  });

  it('refuses a verifier that answers a different number of addresses', async () => {
    const sources = createSources({
      snapshot: createSnapshot(),
      rejected: createRejected({ cap: 10, ttlMs: 10 }),
      candidates: [{ entry, verify: async () => [] }],
      batch: 10,
      concurrency: 1,
      queue: 4,
      now: () => 0,
    });
    await expect(sources.resolve([pool])).rejects.toThrow('different number');
  });
});

describe('verification budget', () => {
  it('runs at most `concurrency` calls at once and refuses work past the queue', async () => {
    let active = 0;
    let peak = 0;
    const release: Array<() => void> = [];
    const sources = createSources({
      snapshot: createSnapshot(),
      rejected: createRejected({ cap: 100, ttlMs: 1000 }),
      candidates: [
        {
          entry,
          verify: async (addresses) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise<void>((resolve) => release.push(resolve));
            active--;
            return addresses.map((): Verdict => 'foreign');
          },
        },
      ],
      batch: 1,
      concurrency: 2,
      queue: 1,
      now: () => 0,
    });
    const addr = (n: number) => `0x${String(n).repeat(40)}`;
    const running = [sources.resolve([addr(1)]), sources.resolve([addr(2)]), sources.resolve([addr(3)])];
    await expect(sources.resolve([addr(4)])).rejects.toThrow('queue is full');
    while (release.length < 2) await new Promise((r) => setTimeout(r, 1));
    expect(peak).toBe(2);
    for (const r of release.splice(0)) r();
    while (release.length < 1) await new Promise((r) => setTimeout(r, 1));
    for (const r of release.splice(0)) r();
    await Promise.all(running);
    expect(peak).toBe(2);
  });
});

describe('childAddress', () => {
  const ref = factory({ source: 'Factory', event: 'PoolCreated', parameter: 'pool' });
  it('lower-cases the address a factory event names', () => {
    expect(childAddress(ref, { pool: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01' })).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01',
    );
  });
  it('gives nothing for a value that is not an address', () => {
    expect(childAddress(ref, { pool: '0x12' })).toBeUndefined();
    expect(childAddress(ref, { pool: 5n })).toBeUndefined();
    expect(childAddress(ref, {})).toBeUndefined();
  });
});
