import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ledgerMoves, type PositionEvent } from './ledger.ts';

const event = (
  kind: PositionEvent['kind'],
  amount0: bigint,
  amount1: bigint,
  block: number,
  logIndex = 0,
): PositionEvent => ({
  kind,
  amount0,
  amount1,
  block: BigInt(block),
  logIndex,
  txHash: `0x${block.toString(16).padStart(64, '0')}`,
});

const summary = (moves: ReturnType<typeof ledgerMoves>) => moves.map((m) => [m.kind, m.token, m.amount] as const);

describe('ledgerMoves', () => {
  it('opens with the first deposit, adds after it, and writes no move for a zero amount', () => {
    const moves = ledgerMoves([event('increase', 5n, 0n, 1), event('increase', 3n, 4n, 2)], true);
    expect(summary(moves)).toEqual([
      ['open', 0, 5n],
      ['add', 0, 3n],
      ['add', 1, 4n],
    ]);
  });

  it('calls the first deposit an add for a position this wallet did not mint', () => {
    expect(summary(ledgerMoves([event('increase', 1n, 1n, 1)], false))).toEqual([
      ['add', 0, 1n],
      ['add', 1, 1n],
    ]);
  });

  it('takes the released principal first and the rest of a collect as the fee', () => {
    const moves = ledgerMoves(
      [event('increase', 100n, 100n, 1), event('decrease', 40n, 0n, 2), event('collect', 47n, 2n, 2, 1)],
      true,
    );
    expect(summary(moves)).toEqual([
      ['open', 0, 100n],
      ['open', 1, 100n],
      ['remove', 0, -40n],
      ['claim', 0, -7n],
      ['claim', 1, -2n],
    ]);
  });

  it('counts a collect before any decrease entirely as fees', () => {
    expect(summary(ledgerMoves([event('increase', 9n, 9n, 1), event('collect', 5n, 0n, 2)], true)).at(-1)).toEqual([
      'claim',
      0,
      -5n,
    ]);
  });

  it('refuses events out of order or with a negative amount', () => {
    expect(() => ledgerMoves([event('increase', 1n, 1n, 2), event('collect', 1n, 1n, 1)], true)).toThrow(RangeError);
    expect(() => ledgerMoves([event('increase', -1n, 1n, 1)], true)).toThrow(RangeError);
  });

  it('keeps every collected unit: claims plus the principal taken equal the collects, and owed never goes negative', () => {
    const amount = fc.bigInt({ min: 0n, max: 10n ** 24n });
    const kinds = fc.constantFrom('increase', 'decrease', 'collect');
    fc.assert(
      fc.property(fc.array(fc.tuple(kinds, amount, amount), { maxLength: 40 }), (steps) => {
        const events = steps.map(([kind, a, b], i) => event(kind, a, b, i + 1));
        const moves = ledgerMoves(events, true);
        for (const token of [0, 1] as const) {
          // Naive oracle: replay each token on its own.
          let owed = 0n;
          let claimed = 0n;
          let principal = 0n;
          for (const e of events) {
            const a = token === 0 ? e.amount0 : e.amount1;
            if (e.kind === 'decrease') owed += a;
            if (e.kind === 'collect') {
              const taken = a < owed ? a : owed;
              owed -= taken;
              principal += taken;
              claimed += a - taken;
            }
          }
          const fees = moves.filter((m) => m.kind === 'claim' && m.token === token).reduce((s, m) => s - m.amount, 0n);
          const collected = events
            .filter((e) => e.kind === 'collect')
            .reduce((s, e) => s + (token === 0 ? e.amount0 : e.amount1), 0n);
          expect(fees).toBe(claimed);
          expect(fees + principal).toBe(collected);
          expect(owed >= 0n).toBe(true);
        }
      }),
    );
  });
});
