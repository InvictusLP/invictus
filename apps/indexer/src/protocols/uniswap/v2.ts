import { uniswap } from '@invictus/protocols';
import { reserveV2Variant } from '../reserve/v2.ts';

const { v2, deployments } = uniswap;

/** Uniswap v2 on Ethereum: pairs announced by the factory's `PairCreated`, every one charging the same 0.3%. */
export const v2Variant = reserveV2Variant({
  variant: 'v2',
  abi: { factory: v2.abi.factory, pool: v2.abi.pair },
  created: {
    event: 'PairCreated',
    parameter: 'pair',
    parse: (args) => {
      const { token0, token1, pair } = v2.parse.pairCreated(args);
      return { token0, token1, pool: pair };
    },
  },
  deployments,
  feePpb: v2.feePpb,
});
