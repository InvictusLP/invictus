import { base58 } from '@invictus/protocols';
import { describe, expect, it } from 'vitest';
import { addressText, fromBase58 } from './address.ts';

describe('addressText', () => {
  it('writes an EVM reference as 0x hex', () => {
    expect(addressText('eip155:1', Buffer.from('ab'.repeat(20), 'hex'))).toBe(`0x${'ab'.repeat(20)}`);
  });

  it('writes a Solana account in base58, keeping leading zero bytes as 1', () => {
    expect(base58(new Uint8Array(32))).toBe('1'.repeat(32));
    expect(base58(Uint8Array.from([0, 0, 1]))).toBe('112');
    expect(base58(Buffer.from(`${'00'.repeat(31)}ff`, 'hex'))).toBe(`${'1'.repeat(31)}5Q`);
  });
});

describe('fromBase58', () => {
  it('reverses base58 for 32-byte accounts', () => {
    for (const hex of ['00'.repeat(32), `${'00'.repeat(31)}ff`, 'ff'.repeat(32), `00${'ab'.repeat(31)}`]) {
      expect(fromBase58(base58(Buffer.from(hex, 'hex')))?.toString('hex')).toBe(hex);
    }
  });

  it('refuses a character outside the alphabet and a wrong length', () => {
    expect(fromBase58('0OIl')).toBeUndefined();
    expect(fromBase58('1112')).toBeUndefined();
  });
});
