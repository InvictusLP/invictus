import type { ChainRead } from '../define.ts';
import type { Registry } from '../registry.ts';
import type { Candidate } from './verify.ts';

/** The pool sources an unknown emitter may be, each with the factories of its pair on its chain. */
export function candidatesOf(pairs: Registry['pairs'], read: ChainRead): Candidate[] {
  return pairs.flatMap((pair) =>
    Object.entries(pair.variant.sources).flatMap(([name, source]) => {
      const { verify, address } = source;
      if (verify === undefined || address === undefined) return [];
      const factories = pair.variant.deployments
        .filter((deployment) => deployment.chain === pair.chain.id && deployment.role === address.source)
        .map((deployment) => deployment.address.toLowerCase());
      return [
        {
          entry: { pair: `${pair.protocol}/${pair.variant.name}`, source: name },
          verify: (addresses: readonly string[]) => verify(addresses, read, factories),
        },
      ];
    }),
  );
}
