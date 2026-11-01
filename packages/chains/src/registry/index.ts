import { z } from 'zod';
import { type EndpointConfig, endpointConfigSchema } from '../transport/endpoint.ts';
import { tiers } from '../transport/tiers.ts';
import { arc } from './arc.ts';
import { base } from './base.ts';
import { bsc } from './bsc.ts';
import { ethereum } from './ethereum.ts';
import { hyperevm } from './hyperevm.ts';
import { robinhood } from './robinhood.ts';
import { type ChainSpec, endpointVariable } from './spec.ts';

export type { ChainSpec } from './spec.ts';

/** Every EVM chain INVICTUS reads. Adding one is a file here and one line below. */
export const evmChains: readonly ChainSpec[] = [ethereum, base, bsc, arc, hyperevm, robinhood];

/**
 * The environment fragment for the endpoints: one optional URL per chain and tier. A process composes it with
 * `parseEnv` from `@invictus/config`; this package never reads `process.env`.
 */
export const chainsEnv = Object.fromEntries(
  evmChains.flatMap((spec) =>
    tiers.map(
      (tier) =>
        [
          endpointVariable(spec, tier),
          z
            .url({ protocol: /^https?$/ })
            .max(2048)
            .optional(),
        ] as const,
    ),
  ),
);

type Source = Readonly<Record<string, string | undefined>>;

/** The configured endpoints of `spec`, one per tier that has a URL. The id is `<slug>-<tier>`, never the URL. */
export function endpointsFromEnv(spec: ChainSpec, env: Source): EndpointConfig[] {
  return tiers.flatMap((tier) => {
    const url = env[endpointVariable(spec, tier)];
    if (url === undefined || url === '') return [];
    return [endpointConfigSchema.parse({ id: `${spec.slug.toLowerCase()}-${tier}`, tier, url })];
  });
}
