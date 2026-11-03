import type { Measured } from '@invictus/contracts';
import { createAmount, createRatio, formatRatio, type Ratio } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { usdFigure } from './figure.ts';
import { type Swap, valueSwaps } from './swap.ts';

const exact = (value: bigint, observedAt = 100): Measured<Ratio> => ({
  status: 'exact',
  value: createRatio(value, 1n),
  observedAt,
});
const swap = (revision: bigint, pool: string, quote: string, atoms: bigint, poolPrice: bigint): Swap => ({
  revision,
  pool,
  quote,
  quoteAmount: createAmount(atoms, 6),
  poolPrice: createRatio(poolPrice, 1n),
});
const text = (m: Measured<Ratio>) => (m.status === 'exact' ? formatRatio(m.value, 2, 'floor') : m.status);

describe('valueSwaps', () => {
  it('values each swap at the quote price at its place in the order, whatever the input order', () => {
    // Quote Q is routed through pool r; its price is the latest pool price of r.
    const quotes = {
      routePools: new Map([['Q', new Set(['r'])]]),
      price: (_token: string, prices: ReadonlyMap<string, Ratio>): Measured<Ratio> => {
        const latest = prices.get('r');
        return latest
          ? { status: 'exact', value: latest, observedAt: 100 }
          : { status: 'unavailable', reason: 'no route' };
      },
    };
    const swaps = [
      swap(3n, 'p', 'Q', 1_000_000n, 1n),
      swap(1n, 'r', 'Q', 1_000_000n, 2n),
      swap(2n, 'p', 'Q', 1_000_000n, 1n),
      swap(4n, 'r', 'Q', 1_000_000n, 5n),
    ];
    const { values, coverage } = valueSwaps(swaps, quotes);
    expect(values.map((v) => [v.revision, text(v.usd)])).toEqual([
      [1n, '2.00'],
      [2n, '2.00'],
      [3n, '2.00'],
      [4n, '5.00'],
    ]);
    expect(coverage).toBe('complete');
  });

  it('recomputes a quote price only when one of its route pools moved', () => {
    let calls = 0;
    const quotes = {
      routePools: new Map([['Q', new Set(['r'])]]),
      price: () => {
        calls += 1;
        return exact(1n);
      },
    };
    valueSwaps(
      [swap(1n, 'p', 'Q', 1n, 1n), swap(2n, 'p', 'Q', 1n, 1n), swap(3n, 'r', 'Q', 1n, 1n), swap(4n, 'p', 'Q', 1n, 1n)],
      quotes,
    );
    expect(calls).toBe(2);
  });

  it('gives no USD value without an exact quote price and reports partial or no coverage', () => {
    const quotes = {
      routePools: new Map<string, Set<string>>(),
      price: (token: string): Measured<Ratio> =>
        token === 'old' ? { status: 'stale', value: createRatio(1n, 1n), observedAt: 1 } : exact(1n),
    };
    const mixed = valueSwaps([swap(1n, 'p', 'Q', 1_000_000n, 1n), swap(2n, 'p', 'old', 1_000_000n, 1n)], quotes);
    expect(mixed.values[1]?.usd).toEqual({ status: 'unavailable', reason: 'quote price is stale' });
    expect(mixed.coverage).toBe('partial');
    expect(valueSwaps([swap(1n, 'p', 'old', 1n, 1n)], quotes).coverage).toBe('none');
  });
});

describe('usdFigure', () => {
  const reserve = createAmount(2_000_000n, 6);

  it('sums reserve times price exactly and is as old as its oldest input', () => {
    const figure = usdFigure([
      { amount: reserve, amountObservedAt: 90, price: exact(3n, 100) },
      { amount: reserve, amountObservedAt: 95, price: exact(1n, 80) },
    ]);
    expect(figure).toEqual({ status: 'exact', value: createRatio(8n, 1n), observedAt: 80 });
  });

  it('is stale when any price is, and unavailable rather than partial when a price is missing or disputed', () => {
    const stale: Measured<Ratio> = { status: 'stale', value: createRatio(1n, 1n), observedAt: 10 };
    expect(usdFigure([{ amount: reserve, amountObservedAt: 90, price: stale }]).status).toBe('stale');
    const missing: Measured<Ratio> = { status: 'unavailable', reason: 'no route' };
    expect(
      usdFigure([
        { amount: reserve, amountObservedAt: 90, price: exact(1n) },
        { amount: reserve, amountObservedAt: 90, price: missing },
      ]),
    ).toEqual(missing);
    expect(usdFigure([])).toEqual({ status: 'unavailable', reason: 'no inputs' });
  });
});
