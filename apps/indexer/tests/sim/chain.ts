import type { Rng } from './rng.ts';

type Log = Readonly<{ pool: string; amount: bigint }>;
export type Block = Readonly<{ height: number; hash: string; parent: string; logs: readonly Log[] }>;

const POOLS = ['pool-a', 'pool-b', 'pool-c'] as const;

/** A simulated chain: blocks with seeded logs, and reorgs of a chosen depth. */
export function createChain(rng: Rng) {
  const canonical: Block[] = [{ height: 0, hash: 'h0', parent: '', logs: [] }];
  const mineOn = (parent: Block): Block => ({
    height: parent.height + 1,
    hash: `h${parent.height + 1}-${rng.int(1_000_000)}`,
    parent: parent.hash,
    logs: Array.from({ length: rng.int(4) }, () => ({
      pool: POOLS[rng.int(POOLS.length)] ?? 'pool-a',
      amount: BigInt(rng.int(1_000_000)),
    })),
  });
  const head = (): Block => canonical[canonical.length - 1] as Block;
  return {
    head,
    mine: (): Block => {
      const block = mineOn(head());
      canonical.push(block);
      return block;
    },
    /** Replaces the last `depth` blocks with `depth` new ones, so the head moves up by one. */
    reorg: (depth: number): void => {
      canonical.length = Math.max(1, canonical.length - depth);
      for (let i = 0; i <= depth; i++) canonical.push(mineOn(head()));
    },
    block: (height: number): Block | undefined => canonical[height],
    canonical: (): readonly Block[] => canonical,
  };
}

export type SimChain = ReturnType<typeof createChain>;
