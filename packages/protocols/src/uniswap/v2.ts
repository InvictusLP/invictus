import { type Abi, type AbiEvent, toEventSelector } from 'viem';
import { z } from 'zod';
import { createEvmDecoder } from '../decode/evm.ts';
import factory from './abi/v2-factory.json' with { type: 'json' };
import pair from './abi/v2-pair.json' with { type: 'json' };

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const pairCreated = z.strictObject({
  token0: address,
  token1: address,
  pair: address,
  unnamed3: z.bigint().nonnegative(),
});

const topic = (abi: Abi, name: string): string => {
  const event = abi.find((item): item is AbiEvent => item.type === 'event' && item.name === name);
  if (!event) throw new TypeError(`The ABI has no ${name} event`);
  return toEventSelector(event);
};

export const v2 = {
  name: 'v2',
  family: 'product',
  abi: { factory: factory as Abi, pair: pair as Abi },
  decode: { factory: createEvmDecoder(factory as Abi), pair: createEvmDecoder(pair as Abi) },
  /** topic0 of the events a reader asks logs by. */
  topics: {
    pairCreated: topic(factory as Abi, 'PairCreated'),
    swap: topic(pair as Abi, 'Swap'),
    sync: topic(pair as Abi, 'Sync'),
  },
  /** Every v2 pair takes 0.3% of its input, in parts per billion. */
  feePpb: 3_000_000n,
  /** The arguments of `PairCreated`, checked once; anything else is a defect and throws. */
  parse: { pairCreated: (args: unknown) => pairCreated.parse(args) },
} as const;
