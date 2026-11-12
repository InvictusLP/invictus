import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/raydium-cpmm-reserves.json' with { type: 'json' };
import { reservesAfterSwap } from './reserves.ts';
import type { CpmmSwap } from './swap-event.ts';

const event = (row: (typeof fixture.swaps)[number]): CpmmSwap => ({
  pool: 'B5oZhRDmdazrJoDSJSL9EQw6Fe9M46aG98bvXH3h1QNi',
  inputVaultBefore: BigInt(row.inputVaultBefore),
  outputVaultBefore: BigInt(row.outputVaultBefore),
  inputAmount: BigInt(row.inputAmount),
  outputAmount: BigInt(row.outputAmount),
  inputTransferFee: 0n,
  outputTransferFee: 0n,
  baseInput: true,
  inputMint: row.inputMint,
  outputMint: row.outputMint,
  tradeFee: BigInt(row.tradeFee),
  creatorFee: BigInt(row.creatorFee),
  creatorFeeOnInput: row.creatorFeeOnInput,
});
const config = { protocolFeeRate: BigInt(fixture.protocolFeeRate), fundFeeRate: BigInt(fixture.fundFeeRate) };
type Row = (typeof fixture.swaps)[number];
const row = (at: number) => fixture.swaps[at] as Row;
// Positions in the fixture of the pairs that are adjacent transactions of the pool.
const PAIRS: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [3, 4],
  [5, 6],
  [7, 8],
];

describe('reservesAfterSwap', () => {
  // The next swap of the pool states the reserves it ran against: they are what this one left, to the unit.
  it.each(PAIRS)('equals the reserves the next swap ran against (swaps %i and %i)', (from, to) => {
    const prev = row(from);
    const next = row(to);
    const left = reservesAfterSwap(event(prev), config);
    const ran = new Map([
      [next.inputMint, BigInt(next.inputVaultBefore)],
      [next.outputMint, BigInt(next.outputVaultBefore)],
    ]);
    expect(left?.input).toBe(ran.get(prev.inputMint));
    expect(left?.output).toBe(ran.get(prev.outputMint));
  });

  it('refuses an output-fixed swap and one with a transfer fee', () => {
    const base = event(row(0));
    expect(reservesAfterSwap({ ...base, baseInput: false }, config)).toBeUndefined();
    expect(reservesAfterSwap({ ...base, inputTransferFee: 1n }, config)).toBeUndefined();
  });
});
