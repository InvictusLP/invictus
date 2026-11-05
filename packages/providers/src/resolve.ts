import type { Answered } from './adapters/call.ts';
import type { Source } from './allocation.ts';

/**
 * Asks the sources of a field in allocation order and stops at the first answer: a later source is asked only when the
 * one before had none, never in parallel. `ask` returns undefined for a source that has no adapter for the field,
 * which is skipped. With no answer the reason names each source and why, and the cost is what was spent asking.
 */
export const firstAnswer = async <T>(
  sources: readonly Source[],
  ask: (source: Source) => Promise<Answered<T>> | undefined,
): Promise<Answered<T>> => {
  let cost = 0;
  const reasons: string[] = [];
  for (const source of sources) {
    const answered = await ask(source);
    if (answered === undefined) continue;
    cost += answered.cost;
    if (!('unavailable' in answered.reading)) return { reading: answered.reading, cost };
    reasons.push(`${source}: ${answered.reading.unavailable}`);
  }
  return { reading: { unavailable: reasons.join('; ') || 'no source can be asked' }, cost };
};
