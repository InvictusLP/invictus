import { describe, expect, it } from 'vitest';
import { base58 } from './address.ts';

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

describe('base58', () => {
  it('keeps each leading zero byte as a 1', () => {
    expect(base58(new Uint8Array(32))).toBe('1'.repeat(32));
    expect(base58(Uint8Array.from([0, 0, 1]))).toBe('112');
    expect(base58(bytes(`${'00'.repeat(31)}ff`))).toBe(`${'1'.repeat(31)}5Q`);
  });

  it('writes the wrapped SOL mint as Solana does', () => {
    const mint = '069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001';
    expect(base58(bytes(mint))).toBe('So11111111111111111111111111111111111111112');
  });
});
