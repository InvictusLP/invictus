import { aerodrome } from '@invictus/protocols';
import { tickV3Variant } from '../tick/v3.ts';

/** A Slipstream pool's fee is read from the pool, where a fee module may change it, so `PoolCreated` leaves it unknown. */
export const slipstreamVariant = tickV3Variant({
  variant: 'slipstream',
  poolKey: 'tickSpacing',
  ...aerodrome.slipstream,
  deployments: aerodrome.deployments,
});
