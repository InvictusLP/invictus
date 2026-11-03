import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { defineVariant, factory, finality, follow, identity, time } from './define.ts';

const abi = [
  {
    type: 'event',
    name: 'Swap',
    inputs: [{ name: 'amount0', type: 'int256', indexed: false }],
  },
] as const;

describe('defineVariant', () => {
  it('types handler keys and arguments from the ABI', () => {
    defineVariant({
      name: 'v3',
      family: 'tick',
      sources: { Pool: { role: 'pool', abi, address: factory({ source: 'F', event: 'E', parameter: 'p' }) } },
      deployments: [{ chain: createChainId('eip155:1'), role: 'factory', address: '0x1' }],
      handlers: {
        'Pool:Swap': ({ event }) => {
          const amount: bigint = event.args.amount0 as bigint;
          void amount;
        },
        // @ts-expect-error `Burn` is not an event of the ABI
        'Pool:Burn': () => {},
      },
    });
  });

  it('rejects a handler for a source the variant lacks', () => {
    defineVariant({
      name: 'v3',
      family: 'tick',
      sources: { Pool: { role: 'pool', abi, address: factory({ source: 'F', event: 'E', parameter: 'p' }) } },
      deployments: [],
      handlers: {
        // @ts-expect-error `Ghost` is not a source
        'Ghost:Swap': () => {},
      },
    });
  });
});

describe('strategy helpers', () => {
  it('describe each strategy as data', () => {
    expect(follow.range({ coalesceMs: 300, maxSpan: 200 })).toEqual({ kind: 'range', coalesceMs: 300, maxSpan: 200 });
    expect(finality.depth({ forkBound: 4000 })).toEqual({ kind: 'depth', forkBound: 4000 });
    expect([follow.perBlock().kind, finality.tag().kind, time.slot().kind, identity.slotOrder().kind]).toEqual([
      'per-block',
      'tag',
      'slot',
      'slot-order',
    ]);
  });
});
