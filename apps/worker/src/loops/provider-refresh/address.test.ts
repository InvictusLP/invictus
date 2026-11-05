import { describe, expect, it } from 'vitest';
import { addressText } from './address.ts';

describe('addressText', () => {
  it('writes an EVM address as 0x and hex', () => {
    expect(addressText('evm', 'ab'.repeat(20))).toBe(`0x${'ab'.repeat(20)}`);
  });

  it('writes a Solana account in base58, the wrapped SOL mint and the zero account included', () => {
    const wsol = '069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001';
    expect(addressText('svm', wsol)).toBe('So11111111111111111111111111111111111111112');
    expect(addressText('svm', '00'.repeat(32))).toBe('1'.repeat(32));
  });
});
