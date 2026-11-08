import { ramses } from '@invictus/protocols';
import { reserveV2Variant } from '../reserve/v2.ts';

/** Ramses v2 on HyperEVM: Solidly pairs whose factory emits Uniswap v2's `PairCreated`. */
export const v2Variant = reserveV2Variant({
  variant: 'v2',
  abi: { factory: ramses.v2.abi.factory, pool: ramses.v2.abi.pair },
  created: {
    event: 'PairCreated',
    parameter: 'pair',
    parse: (args) => {
      const { pair, token0, token1 } = ramses.v2.parse.pairCreated(args);
      return { token0, token1, pool: pair };
    },
  },
  deployments: ramses.deployments,
});
