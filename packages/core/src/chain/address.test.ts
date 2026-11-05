import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { base58, fromBase58 } from './address.ts';

const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Schoolbook oracle: divide the byte string by 58 until it is zero, no big integers. */
const oracle = (input: Uint8Array): string => {
  let digits = [...input];
  let out = '';
  while (digits.some((d) => d !== 0)) {
    let carry = 0;
    digits = digits.map((d) => {
      const value = carry * 256 + d;
      carry = value % 58;
      return Math.floor(value / 58);
    });
    out = ALPHABET[carry] + out;
  }
  const zeros = input.findIndex((b) => b !== 0);
  return '1'.repeat(zeros === -1 ? input.length : zeros) + out;
};

describe('base58', () => {
  // Input is an account, 32 bytes; the encoder is quadratic in the length, so the property goes to 64 bytes.
  it('equals the schoolbook oracle for any bytes up to 64, leading zeros included', () => {
    const withZeros = fc
      .tuple(fc.nat(8), fc.uint8Array({ maxLength: 56 }))
      .map(([zeros, rest]) => Uint8Array.from([...new Array<number>(zeros).fill(0), ...rest]));
    fc.assert(
      fc.property(fc.oneof(fc.uint8Array({ maxLength: 64 }), withZeros), (input) => {
        expect(base58(input)).toBe(oracle(input));
      }),
    );
  });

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

describe('fromBase58', () => {
  it('is the inverse of base58 for any bytes, leading zeros included', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (input) => {
        expect(fromBase58(base58(input))).toEqual(input);
      }),
    );
  });

  it('refuses a character outside the alphabet', () => {
    expect(fromBase58('0OIl')).toBeUndefined();
  });
});
