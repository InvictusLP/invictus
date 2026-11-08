import { ramses } from '@invictus/protocols';
import { decodeFunctionResult, encodeFunctionData, type Hex } from 'viem';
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
  // PairCreated has no curve flag; the verified pair ABI exposes stable().
  acceptCreated: async (events, read) => {
    const answers = await read(
      events.map((args) => ({
        target: ramses.v2.parse.pairCreated(args).pair as Hex,
        callData: encodeFunctionData({ abi: ramses.v2.abi.pair, functionName: 'stable' }),
      })),
    );
    return events.map((_, i) => {
      const answer = answers[i];
      if (!answer?.ok) throw new Error('could not read Ramses curve type');
      return decodeFunctionResult({ abi: ramses.v2.abi.pair, functionName: 'stable', data: answer.data }) === false;
    });
  },
  deployments: ramses.deployments,
});
