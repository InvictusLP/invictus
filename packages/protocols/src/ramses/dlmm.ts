import type { Abi } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/dlmm-factory.json' with { type: 'json' };
import pair from './abi/dlmm-pair.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const pairCreated = z.strictObject({
  tokenX: address,
  tokenY: address,
  binStep: z.bigint().positive().max(0xffffn),
  LBPair: address,
  pid: z.bigint().nonnegative(),
});

/**
 * Ramses DLMM: a Liquidity Book pool. Liquidity sits in bins of one price each, `binStep` basis points apart; a swap
 * walks the bins from the active `id`. Amounts travel as packed words (`unpackAmounts`): token X in the low 128 bits,
 * token Y above. The bin math is not here yet: this variant decodes events only.
 */
export const dlmm = {
  name: 'dlmm',
  family: 'bin',
  abi: { factory: factory as Abi, pair: pair as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pair: createEvmDecoder(pair as Abi) },
  /** The arguments of `LBPairCreated`, checked once; anything else is a defect and throws. */
  parse: { pairCreated: (args: unknown) => pairCreated.parse(args) },
} as const;
