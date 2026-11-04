import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCommitted } from './committed.ts';
import { findFork, type HashesAt } from './fork.ts';

/** `count` committed blocks, highest first; the chain agrees with ours from index `forkIndex` down. */
function history(count: number, forkIndex: number) {
  const committed = Array.from({ length: count }, (_, i) => ({ height: 1000 - i * 3, hash: `ours-${i}` }));
  const canonical = new Map(committed.map((block, i) => [block.height, i >= forkIndex ? block.hash : `theirs-${i}`]));
  let reads = 0;
  const hashesAt: HashesAt = async (heights) => {
    reads += heights.length;
    return new Map(heights.flatMap((h) => (canonical.has(h) ? [[h, canonical.get(h) as string] as const] : [])));
  };
  return { committed, canonical, hashesAt, reads: () => reads };
}

/** The walk the search must equal: the first committed block, going down, that the chain agrees with. */
const linearWalk = (committed: readonly { height: number; hash: string }[], canonical: ReadonlyMap<number, string>) =>
  committed.findIndex((block) => canonical.get(block.height) === block.hash);

describe('findFork', () => {
  it('finds a one-block reorg in one round', async () => {
    const { committed, hashesAt } = history(100, 1);
    expect(await findFork(committed, hashesAt)).toEqual({ kind: 'found', block: committed[1], rounds: 1 });
  });

  it('finds nothing to roll back when the newest block is canonical', async () => {
    const { committed, hashesAt } = history(100, 0);
    expect(await findFork(committed, hashesAt)).toMatchObject({ kind: 'found', block: committed[0] });
  });

  it('halts when no committed block within the bound is canonical', async () => {
    const { committed, hashesAt } = history(100, 100);
    expect(await findFork(committed, hashesAt)).toMatchObject({ kind: 'too-deep' });
  });

  it('halts with nothing committed', async () => {
    expect(await findFork([], async () => new Map())).toEqual({ kind: 'too-deep', rounds: 0 });
  });

  it('treats a height the chain does not have as not matching', async () => {
    const { committed } = history(10, 3);
    const found = await findFork(committed, async () => new Map());
    expect(found.kind).toBe('too-deep');
  });

  it('fails loudly when the answers are not monotone, because the chain moved while we asked', async () => {
    const { committed } = history(40, 20);
    let round = 0;
    // The first round sees a fork at index 20; the second agrees with the young blocks and not the old: no fork fits.
    const flapping: HashesAt = async (heights) => {
      const agrees = round++ === 0 ? (i: number) => i >= 20 : (i: number) => i < 25;
      return new Map(
        heights.map((h) => {
          const i = committed.findIndex((block) => block.height === h);
          return [h, agrees(i) ? (committed[i]?.hash as string) : 'other'] as const;
        }),
      );
    };
    await expect(findFork(committed, flapping)).rejects.toThrow();
  });

  it('D1: a block that held no rows is never taken for canonical', async () => {
    // Rows sit at 10 (canonical) and 20 (orphaned); 21..24 hold none, so only the tip 25 is committed above 20.
    // A walk that calls an empty block canonical stops at 24, above the fork; the search must land on 10.
    const committed = createCommitted(100);
    for (const [height, hash] of [
      [10, 'a10'],
      [20, 'a20'],
      [25, 'a25'],
    ] as const)
      committed.record(height, hash);
    const canonical = new Map([
      [10, 'a10'],
      [20, 'b20'],
      [25, 'b25'],
    ]);
    const found = await findFork(committed.newestFirst(), async (heights) => {
      expect(heights.every((h) => [10, 20, 25].includes(h))).toBe(true);
      return new Map(heights.map((h) => [h, canonical.get(h) as string]));
    });
    expect(found).toMatchObject({ kind: 'found', block: { height: 10, hash: 'a10' } });
  });

  it('equals a linear walk on random histories, within the round and header bounds', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4001 }), fc.nat(), async (count, seed) => {
        const forkIndex = seed % (count + 1);
        const { committed, canonical, hashesAt, reads } = history(count, forkIndex);
        const found = await findFork(committed, hashesAt);
        const expected = linearWalk(committed, canonical);
        if (expected === -1) expect(found.kind).toBe('too-deep');
        else expect(found).toMatchObject({ kind: 'found', block: committed[expected] });
        const rounds = 1 + Math.ceil(Math.log(count) / Math.log(17));
        expect(found.rounds).toBeLessThanOrEqual(rounds);
        expect(reads()).toBeLessThanOrEqual(8 + 13 + 16 * rounds);
      }),
      { numRuns: 500 },
    );
  });
});
