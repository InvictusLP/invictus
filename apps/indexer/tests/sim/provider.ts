import type { Block, SimChain } from './chain.ts';
import type { Rng } from './rng.ts';

/** A simulated provider behind a small read interface; some answers lie, and each answer has an id. */
export function createProvider(chain: SimChain, rng: Rng, settings: { lieRate: number }) {
  let answers = 0;
  const invalid = new Set<number>();
  return {
    invalid: (): ReadonlySet<number> => invalid,
    /** The honest head height. */
    head: (): number => chain.head().height,
    /** The honest header of a block: what an answer's blocks are validated against. */
    header: (height: number): Block | undefined => chain.block(height),
    /** Blocks `from..to`; a lying answer carries a wrong hash on one block, as a node on a stale fork would. */
    blocks: (from: number, to: number): { answer: number; blocks: Block[] } => {
      const answer = ++answers;
      const blocks = chain.canonical().filter((b) => b.height >= from && b.height <= to);
      if (blocks.length === 0 || rng.next() >= settings.lieRate) return { answer, blocks: [...blocks] };
      invalid.add(answer);
      const liar = rng.int(blocks.length);
      return { answer, blocks: blocks.map((b, i) => (i === liar ? { ...b, hash: `lie-${b.hash}` } : b)) };
    },
    setLieRate: (rate: number): void => {
      settings.lieRate = rate;
    },
  };
}
