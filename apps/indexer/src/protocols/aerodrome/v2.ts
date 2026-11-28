import { aerodrome } from '@invictus/protocols';
import { reserveV2Variant } from '../reserve/v2.ts';

/**
 * Aerodrome v2 on Base: Solidly pools, announced by the factory's `PoolCreated`, which names the pool's curve: a stable
 * pool registers with its curve and prices each swap by its own amounts.
 */
export const v2Variant = reserveV2Variant({
  variant: 'v2',
  abi: aerodrome.v2.abi,
  created: {
    event: 'PoolCreated',
    parameter: 'pool',
    parse: (args) => {
      const { token0, token1, pool, stable } = aerodrome.v2.parse.poolCreated(args);
      return { token0, token1, pool, stable };
    },
  },
  deployments: aerodrome.deployments,
});
