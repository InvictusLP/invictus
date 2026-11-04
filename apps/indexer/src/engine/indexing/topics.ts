import { type AbiEvent, toEventSelector } from 'viem';
import type { Registry } from '../registry.ts';

/**
 * The topic0 of every event the pairs handle (or only those named `event`), without repeats: what a range read asks
 * the chain for. The sources decide whose a log is, so no address is asked for.
 */
export function topicsOf(pairs: Registry['pairs'], event?: string): string[] {
  const topics = new Set<string>();
  for (const pair of pairs)
    for (const key of pair.handlers.keys()) {
      const [sourceName = '', eventName = ''] = key.split(':');
      if (event !== undefined && eventName !== event) continue;
      const item = pair.variant.sources[sourceName]?.abi.find(
        (entry): entry is AbiEvent => entry.type === 'event' && entry.name === eventName,
      );
      if (item !== undefined) topics.add(toEventSelector(item));
    }
  return [...topics];
}
