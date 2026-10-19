import { describe, expect, it } from 'vitest';
import { parseEvmAddress, parseSolanaAddress } from './address.ts';

describe('addresses', () => {
  it('stores EVM addresses lowercase, so one address has one key', () => {
    expect(parseEvmAddress('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2')).toBe(
      '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    );
  });

  it('refuses malformed EVM addresses', () => {
    for (const text of [
      '',
      '0x',
      'c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
      '0xZ02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    ]) {
      expect(() => parseEvmAddress(text), text).toThrow(SyntaxError);
    }
  });

  it('accepts a Solana address only when it decodes to 32 bytes', () => {
    expect(parseSolanaAddress('So11111111111111111111111111111111111111112')).toBe(
      'So11111111111111111111111111111111111111112',
    );
    expect(parseSolanaAddress('11111111111111111111111111111111')).toBe('11111111111111111111111111111111');
  });

  it('refuses text that is not base58 or not 32 bytes', () => {
    for (const text of ['', '0OIl', 'So1111111111111111111111111111111111111111', '2'.repeat(60)]) {
      expect(() => parseSolanaAddress(text), text).toThrow(SyntaxError);
    }
  });
});
