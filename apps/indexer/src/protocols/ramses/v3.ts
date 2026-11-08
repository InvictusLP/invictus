import { ramses } from '@invictus/protocols';
import { tickV3Variant } from '../tick/v3.ts';

/**
 * The factory can adjust a pool's fee after `PoolCreated`, so the fee in that event may already be stale: the pool is
 * registered with an unknown fee.
 */
export const v3Variant = tickV3Variant({
  variant: 'v3',
  poolKey: 'tickSpacing',
  ...ramses.v3,
  parse: {
    poolCreated: (args) => {
      const { fee: _created, ...rest } = ramses.v3.parse.poolCreated(args);
      return rest;
    },
  },
  deployments: ramses.deployments,
});
