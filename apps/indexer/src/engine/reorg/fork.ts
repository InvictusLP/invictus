import type { CommittedBlock } from './committed.ts';

/** The canonical hash of each requested height, from one endpoint; a height the chain does not have is absent. */
export type HashesAt = (heights: readonly number[]) => Promise<ReadonlyMap<number, string>>;

export type ForkSearch = Readonly<
  | { kind: 'found'; block: CommittedBlock; rounds: number }
  /** No committed block within the bound is canonical: the chain halts instead of guessing. */
  | { kind: 'too-deep'; rounds: number }
>;

/** Blocks probed one by one at the top, where almost every reorg ends. */
const DENSE = 8;
/** Probes of every round after the first. */
const WIDTH = 16;

/** Indices 0..7, then 8, 16, 32, ... and the last one: the first round, which answers a shallow reorg alone. */
function firstProbes(count: number): number[] {
  const probes = new Set<number>();
  for (let i = 0; i < Math.min(DENSE, count); i++) probes.add(i);
  for (let i = DENSE; i < count; i *= 2) probes.add(i);
  probes.add(count - 1);
  return [...probes];
}

/** Up to `WIDTH` indices spread evenly strictly between `lo` and `hi`. */
function between(lo: number, hi: number): number[] {
  const gap = hi - lo - 1;
  if (gap <= WIDTH) return Array.from({ length: gap }, (_, i) => lo + 1 + i);
  return Array.from({ length: WIDTH }, (_, i) => lo + 1 + Math.floor(((i + 1) * gap) / (WIDTH + 1)));
}

/**
 * The highest committed block that is still canonical. Whether a committed block matches the chain only turns from
 * false to true going down, because a hash commits to its parents, so a search over the blocks we hold finds the turn:
 * one round of probes at the top and then `WIDTH` at a time. A height the chain answers with another hash, or not at
 * all, does not match; a block we hold no hash for is not in `committed` and so is never taken for canonical.
 *
 * `committed` is highest first and holds at most the blocks within the fork bound.
 */
export async function findFork(committed: readonly CommittedBlock[], hashesAt: HashesAt): Promise<ForkSearch> {
  let rounds = 0;
  let lo = -1;
  let hi = committed.length;
  const probe = async (indices: readonly number[]): Promise<void> => {
    rounds++;
    const canonical = await hashesAt(indices.map((i) => (committed[i] as CommittedBlock).height));
    for (const i of indices) {
      const block = committed[i] as CommittedBlock;
      if (canonical.get(block.height) === block.hash) hi = Math.min(hi, i);
      else lo = Math.max(lo, i);
    }
    // A hash cannot match below a block that does not: the chain moved while we asked, so the answer is not one.
    if (hi <= lo) throw new Error('the chain changed during the fork search');
  };
  if (committed.length === 0) return { kind: 'too-deep', rounds };
  await probe(firstProbes(committed.length));
  if (hi === committed.length) return { kind: 'too-deep', rounds };
  while (hi - lo > 1) await probe(between(lo, hi));
  return { kind: 'found', block: committed[hi] as CommittedBlock, rounds };
}
