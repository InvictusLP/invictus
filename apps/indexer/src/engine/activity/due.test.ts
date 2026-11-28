import type { LivePort } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import { binSwapAt, reserveSwapAt, swapAt } from '../../../tests/integration/fixtures.ts';
import { ActivityBook, type DueTarget, markDeltaGroups, rulesOf } from './due.ts';
import { defaultActivitySettings as settings } from './settings.ts';

const POOL = '0xa1';
const Q96 = 2n ** 96n;
const swap = (timeSec: number, n: number, sqrtPrice: bigint, liquidity = 1_000_000n) => ({
  ...swapAt(POOL, timeSec, n, sqrtPrice, 10n),
  liquidity,
});

describe('activity book', () => {
  describe('on a constant-product pool', () => {
    const t0 = 1_800_000_000;
    const at = (n: number, reserve0: bigint, reserve1: bigint) =>
      reserveSwapAt(POOL, t0 + n * 2, n, [reserve0, reserve1], 10n);

    it('turns busy when the reserves move the price past the threshold', () => {
      const book = new ActivityBook(rulesOf(settings));
      book.observe([at(1, 1_000_000n, 1_000_000n)]);
      // Same liquidity, price +1%: the reserve ratio moved past the 0.5% threshold.
      book.observe([at(2, 995_037n, 1_004_975n)]);
      expect(book.classOf(POOL, (t0 + 4) * 1000)).toBe('busy');
    });

    it('turns busy when √(reserve0 · reserve1) changes past the liquidity threshold at the same price', () => {
      const book = new ActivityBook(rulesOf(settings));
      book.observe([at(1, 1_000_000n, 1_000_000n)]);
      book.observe([at(2, 1_050_000n, 1_050_000n)]);
      expect(book.classOf(POOL, (t0 + 4) * 1000)).not.toBe('busy');
      book.observe([at(3, 1_400_000n, 1_400_000n)]);
      expect(book.classOf(POOL, (t0 + 6) * 1000)).toBe('busy');
    });
  });

  describe('on a bin pool', () => {
    const t0 = 1_800_000_000;
    const at = (n: number, activeBinId: number) => binSwapAt(POOL, t0 + n * 2, n, activeBinId, 100, 10n);

    it('turns busy when the active bin moves the price past the threshold and has no liquidity rule', () => {
      const book = new ActivityBook(rulesOf(settings));
      book.observe([at(1, 8_388_608)]);
      // One bin of a 1% step is a price move of 1%, past the 0.5% threshold.
      book.observe([at(2, 8_388_609)]);
      expect(book.classOf(POOL, (t0 + 4) * 1000)).toBe('busy');
    });

    it('stays calm while the bin does not move', () => {
      const book = new ActivityBook(rulesOf(settings));
      book.observe([at(1, 8_388_608), at(2, 8_388_608)]);
      expect(book.classOf(POOL, (t0 + 4) * 1000)).not.toBe('busy');
    });
  });

  describe('on an oracle pool', () => {
    const t0 = 1_800_000_000;
    const at = (n: number, price: bigint) => {
      const { sqrtPrice: _s, tick: _t, liquidity: _l, ...base } = swapAt(POOL, t0 + n * 2, n, 1n, 10n);
      return { ...base, executionPriceX128: price };
    };

    it('turns busy when a swap executes past the threshold from the last one', () => {
      const book = new ActivityBook(rulesOf(settings));
      book.observe([at(1, 2n ** 128n)]);
      book.observe([at(2, (2n ** 128n * 1010n) / 1000n)]);
      expect(book.classOf(POOL, (t0 + 4) * 1000)).toBe('busy');
    });
  });

  it('calls a pool slow until a swap moves the price by the threshold, busy for the window, then back', () => {
    const book = new ActivityBook(rulesOf(settings));
    const t0 = 1_800_000_000;
    expect(book.classOf(POOL, t0 * 1000)).toBe('slow');
    book.observe([swap(t0, 1, Q96)]);
    expect(book.classOf(POOL, t0 * 1000)).toBe('active');
    // sqrt price +0.3% is a price move of about 0.6%, past the 0.5% threshold.
    book.observe([swap(t0 + 10, 2, (Q96 * 1003n) / 1000n)]);
    expect(book.classOf(POOL, (t0 + 10) * 1000)).toBe('busy');
    expect(book.classOf(POOL, (t0 + 10) * 1000 + settings.busyForMs + 1)).toBe('slow');
  });

  it('does not make a pool busy for a price move below the threshold or one swap of a changed liquidity below it', () => {
    const book = new ActivityBook(rulesOf(settings));
    const t0 = 1_800_000_000;
    book.observe([swap(t0, 1, Q96), swap(t0 + 2, 2, (Q96 * 10_010n) / 10_000n, 1_050_000n)]);
    expect(book.classOf(POOL, (t0 + 2) * 1000)).not.toBe('busy');
    book.observe([swap(t0 + 4, 3, (Q96 * 10_010n) / 10_000n, 1_300_000n)]);
    expect(book.classOf(POOL, (t0 + 4) * 1000)).toBe('busy');
  });
});

describe('markDeltaGroups', () => {
  const runs: { keys: readonly string[]; args: readonly string[] }[] = [];
  const port: LivePort = {
    run: async (_script, keys, args) => {
      runs.push({ keys, args });
      return args.length / 2;
    },
    command: async () => 0,
    pipeline: async (calls) => calls.map(() => 0),
  };
  const target = (family: DueTarget['family'], poolId: string): DueTarget => ({
    poolId,
    family,
    timeMs: 1_000_000,
    activity: 'slow',
  });

  it('marks each delta group of a family at the last event plus the class bound, and nothing for an exact family', async () => {
    runs.length = 0;
    const marked = await markDeltaGroups(
      port,
      'local',
      'eip155:46630',
      [target('tick', '7'), target('product', '8'), target('vault-product', '9')],
      settings,
    );
    expect(marked).toBe(4);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.keys).toEqual(['local:due:eip155:46630']);
    // A pool without swaps is slow: 120 s after its event.
    expect(runs[0]?.args).toEqual([
      '1120000',
      '7|active-liquidity',
      '1120000',
      '7|balances',
      '1120000',
      '7|depth',
      '1120000',
      '8|balances',
    ]);

    runs.length = 0;
    expect(await markDeltaGroups(port, 'local', 'c', [target('vault-product', '9')], settings)).toBe(0);
    expect(runs).toEqual([]);
  });

  it('waits by the class captured with the target, even after the book has seen later swaps', async () => {
    runs.length = 0;
    const book = new ActivityBook(rulesOf(settings));
    const t0 = 1_800_000_000;
    book.observe([swap(t0, 1, Q96)]);
    const last: DueTarget = {
      poolId: '7',
      family: 'product',
      timeMs: t0 * 1000,
      activity: book.classOf(POOL, t0 * 1000),
    };
    // A later batch moves the price and makes the pool busy; the earlier target keeps its own class.
    book.observe([swap(t0 + 10, 2, (Q96 * 1003n) / 1000n)]);
    expect(book.classOf(POOL, (t0 + 10) * 1000)).toBe('busy');
    await markDeltaGroups(port, 'local', 'c', [last], settings);
    expect(runs[0]?.args[0]).toBe(String(t0 * 1000 + settings.deltaWaitMs.active));
  });
});
