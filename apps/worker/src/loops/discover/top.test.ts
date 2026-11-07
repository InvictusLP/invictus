import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compareDecimal, type Ranked, topK } from './top.ts';

const SCALE = 12n;
/** The oracle: both texts as integers over a common power of ten. */
const scaled = (text: string): bigint => {
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = text.replace(/^-/, '').split('.');
  const value = BigInt(whole) * 10n ** SCALE + BigInt(fraction.padEnd(Number(SCALE), '0'));
  return negative ? -value : value;
};
const decimal = fc
  .tuple(
    fc.boolean(),
    fc.bigInt({ min: 0n, max: 10n ** 20n }),
    fc.option(fc.integer({ min: 0, max: 999_999_999_999 }), { nil: undefined }),
  )
  .map(([negative, whole, fraction]) => {
    const text = fraction === undefined ? `${whole}` : `${whole}.${String(fraction).padStart(12, '0')}`;
    return negative && /[1-9]/.test(text) ? `-${text}` : text;
  });

describe('compareDecimal', () => {
  it('equals the comparison of the scaled integers, for any signs, lengths and trailing zeros', () => {
    fc.assert(
      fc.property(decimal, decimal, (a, b) => {
        const [x, y] = [scaled(a), scaled(b)];
        expect(Math.sign(compareDecimal(a, b))).toBe(x < y ? -1 : x > y ? 1 : 0);
      }),
    );
  });
});

describe('topK', () => {
  const items = fc.array(fc.tuple(decimal, fc.bigInt({ min: 1n, max: 1_000_000n })), { maxLength: 200 }).map((rows) =>
    // A pool is offered once.
    [...new Map(rows.map(([value, id]) => [String(id), { value, id: String(id) } satisfies Ranked])).values()],
  );

  it('equals the first k of a full sort, in the list order, for any offers and k', () => {
    fc.assert(
      fc.property(items, fc.integer({ min: 1, max: 30 }), (offered, k) => {
        const heap = topK(k);
        for (const item of offered) heap.offer(item);
        const oracle = [...offered]
          .sort((a, b) => {
            const [x, y] = [scaled(a.value), scaled(b.value)];
            return x === y ? (BigInt(a.id) < BigInt(b.id) ? -1 : 1) : x > y ? -1 : 1;
          })
          .slice(0, k);
        expect(heap.result()).toEqual(oracle);
      }),
    );
  });

  it('holds nothing beyond k and refuses a k that is not a positive integer', () => {
    expect(() => topK(0)).toThrow(RangeError);
    const heap = topK(2);
    for (let i = 1; i <= 50; i++) heap.offer({ value: String(i), id: String(i) });
    expect(heap.result().map((item) => item.id)).toEqual(['50', '49']);
  });
});
