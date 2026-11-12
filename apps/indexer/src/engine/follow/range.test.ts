import { bloomBits, ChainError, createHeaderRing, type Header, type LogsQuery, type RawLog } from '@invictus/chains';
import { keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { type ChainReads, createRangeFollower } from './range.ts';
import { defaultFollowSettings } from './settings.ts';

const TOPIC = `0x${'a'.repeat(64)}`;
const hex = (n: number) => `0x${n.toString(16)}`;
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

function bloomOf(withTopic: boolean): string {
  const bytes = new Uint8Array(256);
  if (withTopic)
    for (const bit of bloomBits(keccak256(TOPIC as `0x${string}`))) {
      const at = 255 - (bit >> 3);
      bytes[at] = (bytes[at] ?? 0) | (1 << (bit & 7));
    }
  return `0x${Buffer.from(bytes).toString('hex')}`;
}

type Fake = {
  head: number;
  /** Blocks that hold logs (log index = position in the list). */
  logsAt: Map<number, number>;
  /** Blocks whose bloom claims a topic although they hold no log. */
  falseHits: Set<number>;
  /** The provider's own head: a range is silently cut there. */
  cutAt?: number;
  /** An answer with more logs than this is refused as too large. */
  limit?: number;
  calls: LogsQuery[];
  headerReads: number[];
  parentHashes?: Map<number, string>;
};

function fakeChain(fake: Fake): ChainReads {
  const header = (number: number): Header => ({
    number,
    hash: hash(number),
    timestamp: 1000 + number,
    parentHash: fake.parentHashes?.get(number) ?? hash(number - 1),
    logsBloom: bloomOf(fake.logsAt.has(number) || fake.falseHits.has(number)),
  });
  const logsOf = (block: number): RawLog[] =>
    Array.from({ length: fake.logsAt.get(block) ?? 0 }, (_, i) => ({
      address: `0x${'b'.repeat(40)}`,
      topics: [TOPIC],
      data: '0x',
      blockNumber: hex(block),
      blockHash: hash(block),
      transactionHash: hash(9999),
      transactionIndex: '0x0',
      logIndex: hex(i),
    }));
  return {
    head: async () => header(fake.head),
    header: async (n) => {
      fake.headerReads.push(n);
      return header(n);
    },
    logs: async (query) => {
      fake.calls.push(query);
      const to = query.blockHash === undefined ? Math.min(query.toBlock, fake.cutAt ?? Infinity) : query.toBlock;
      const out: RawLog[] = [];
      for (let b = query.fromBlock; b <= to; b++) out.push(...logsOf(b));
      if (fake.limit !== undefined && out.length > fake.limit) throw new ChainError('request', 'too many results');
      return out;
    },
  };
}

const fake = (over: Partial<Fake> = {}): Fake => ({
  head: 20,
  logsAt: new Map(),
  falseHits: new Set(),
  calls: [],
  headerReads: [],
  ...over,
});

function follower(f: Fake, maxSpan = 50, ringSize = 256) {
  const ring = createHeaderRing(ringSize);
  const reads = fakeChain(f);
  // The ring is filled by the reads, as chainReads does.
  const filling: ChainReads = {
    head: async () => {
      const h = await reads.head();
      ring.add(h);
      return h;
    },
    header: async (n) => {
      const h = await reads.header(n);
      ring.add(h);
      return h;
    },
    logs: reads.logs,
  };
  return createRangeFollower({
    reads: filling,
    ring,
    topics: [TOPIC],
    maxSpan,
    ringSize,
    settings: () => defaultFollowSettings,
  });
}

const blocks = (logs: RawLog[]) => logs.map((l) => `${Number(BigInt(l.blockNumber))}:${Number(BigInt(l.logIndex))}`);

describe('range follower', () => {
  it('is idle when the head has not moved', async () => {
    expect(await follower(fake({ head: 5 })).next(5)).toBeNull();
  });

  it('reads the whole range in one call and returns its logs in order', async () => {
    const f = fake({
      logsAt: new Map([
        [3, 2],
        [7, 1],
      ]),
    });
    const batch = await follower(f).next(0);
    expect(batch?.range).toEqual({ from: 1, to: 20 });
    expect(batch?.tip).toMatchObject({ number: 20, timestamp: 1020 });
    expect(blocks(batch?.logs ?? [])).toEqual(['3:0', '3:1', '7:0']);
    expect(f.calls).toHaveLength(1);
  });

  it('moves the checkpoint without a call when no bloom holds a topic (C6)', async () => {
    const f = fake();
    const batch = await follower(f).next(0);
    expect(batch).toMatchObject({ range: { from: 1, to: 20 }, logs: [] });
    expect(f.calls).toHaveLength(0);
  });

  it('reads each header once, not the ones the head read already holds', async () => {
    const f = fake();
    await follower(f).next(0);
    expect(f.headerReads).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
  });

  it.each([2, 10, 20])('rejects a broken link at block %i before reading logs and rereads on retry', async (block) => {
    const parentHashes = new Map([[block, hash(999)]]);
    const f = fake({ logsAt: new Map([[3, 1]]), parentHashes });
    const run = follower(f);
    await expect(run.next(0)).rejects.toMatchObject({ kind: 'invalid' });
    expect(f.calls).toHaveLength(0);
    parentHashes.clear();
    f.headerReads.length = 0;
    const batch = await run.next(0);
    expect(f.headerReads).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(blocks(batch?.logs ?? [])).toEqual(['3:0']);
  });

  it('rejects a broken link even when every bloom is empty', async () => {
    const f = fake({ parentHashes: new Map([[10, hash(999)]]) });
    await expect(follower(f).next(0)).rejects.toMatchObject({ kind: 'invalid' });
    expect(f.calls).toHaveLength(0);
  });

  it('compares parent hashes without regard to hex case', async () => {
    const f = fake({ parentHashes: new Map([[12, hash(11).toUpperCase()]]) });
    expect(await follower(f).next(0)).toMatchObject({ range: { from: 1, to: 20 } });
  });

  it('splits a range the provider calls too large and shrinks the span', async () => {
    const f = fake({
      logsAt: new Map([
        [2, 3],
        [10, 3],
        [18, 3],
      ]),
      limit: 4,
    });
    const followerOfF = follower(f);
    const batch = await followerOfF.next(0);
    expect(blocks(batch?.logs ?? [])).toHaveLength(9);
    expect(followerOfF.span()).toBe(25);
    expect(f.calls.length).toBeGreaterThan(1);
  });

  it('fails when one block alone is refused as too large', async () => {
    const f = fake({ logsAt: new Map([[2, 3]]), limit: 1 });
    await expect(follower(f).next(0)).rejects.toMatchObject({ kind: 'request' });
  });

  it('finds the logs a provider cut off at its own head (C5)', async () => {
    const f = fake({
      logsAt: new Map([
        [5, 1],
        [12, 2],
        [19, 1],
      ]),
      cutAt: 8,
    });
    const batch = await follower(f).next(0);
    expect(blocks(batch?.logs ?? [])).toEqual(['5:0', '12:0', '12:1', '19:0']);
  });

  it('proves a bloom false positive empty by hash without inventing a log', async () => {
    const f = fake({ logsAt: new Map([[5, 1]]), falseHits: new Set([15]) });
    const batch = await follower(f).next(0);
    expect(blocks(batch?.logs ?? [])).toEqual(['5:0']);
    expect(f.calls.some((c) => c.blockHash === hash(15))).toBe(true);
  });

  it('never reads more than maxSpan blocks and walks the chain without gaps', async () => {
    const f = fake({
      head: 100,
      logsAt: new Map([
        [10, 1],
        [55, 1],
        [100, 1],
      ]),
    });
    const run = follower(f, 30);
    let checkpoint = 0;
    const seen: string[] = [];
    for (;;) {
      const batch = await run.next(checkpoint);
      if (batch === null) break;
      expect(batch.range.to - batch.range.from + 1).toBeLessThanOrEqual(30);
      expect(batch.range.from).toBe(checkpoint + 1);
      seen.push(...blocks(batch.logs));
      checkpoint = batch.range.to;
    }
    expect(checkpoint).toBe(100);
    expect(seen).toEqual(['10:0', '55:0', '100:0']);
  });

  it('keeps the range in the ring while the head runs ahead for many polls', async () => {
    const f = fake({ head: 5000, logsAt: new Map([[1, 1]]) });
    const run = follower(f, 20, 64);
    let checkpoint = 0;
    for (let i = 0; i < 100; i++) {
      f.head += 1;
      const batch = await run.next(checkpoint);
      checkpoint = batch?.range.to ?? checkpoint;
    }
    expect(checkpoint).toBe(2000);
  });

  it('refuses a span wider than the ring', () => {
    expect(() =>
      createRangeFollower({
        reads: fakeChain(fake()),
        ring: createHeaderRing(),
        topics: [TOPIC],
        maxSpan: 300,
        ringSize: 256,
        settings: () => defaultFollowSettings,
      }),
    ).toThrow(RangeError);
  });
});
