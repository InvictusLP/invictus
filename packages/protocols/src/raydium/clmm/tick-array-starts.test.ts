import { describe, expect, it } from 'vitest';
import extension from '../../../tests/fixtures/raydium-clmm-bitmap-extension.json' with { type: 'json' };
import { raydiumClmmPool } from '../../../tests/index.ts';
import { decodeClmmPool } from './pool.ts';
import { tickArrayStarts } from './tick-array-starts.ts';

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const program = raydiumClmmPool.owner;
const decoded = decodeClmmPool(raydiumClmmPool, program);
if (!decoded.ok) throw new Error('fixture does not decode');
const account = { owner: extension.owner, data: bytes(extension.data) };

describe('tickArrayStarts', () => {
  // Every start below was found to exist as a tick array account on mainnet when this was written (the extension rows
  // 9 positive and 39 negative; the pool's own bitmap 362): the layout is the program's, not guessed.
  it('lists the arrays of the pool bitmap and of the extension, ascending, once each', () => {
    const result = tickArrayStarts(decoded.pool, extension.pool, account, program);
    if (!result.ok) throw new Error(result.error.message);
    const { starts } = result;
    expect(starts).toEqual([...new Set(starts)].sort((a, b) => a - b));
    expect(starts.filter((s) => s < -30_720 || s >= 30_720)).toHaveLength(9 + 39);
    expect(starts).toContain(-30_720);
    expect(starts.every((s) => s % 60 === 0)).toBe(true);
  });

  it('refuses another pool, another owner, another account and a short account', () => {
    const refused = (change: Partial<typeof account>, key = extension.pool) =>
      tickArrayStarts(decoded.pool, key, { ...account, ...change }, program);
    expect(refused({}, 'So11111111111111111111111111111111111111112').ok).toBe(false);
    expect(refused({ owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }).ok).toBe(false);
    expect(refused({ data: new Uint8Array(1832) }).ok).toBe(false);
    expect(refused({ data: account.data.subarray(0, 100) }).ok).toBe(false);
  });
});
