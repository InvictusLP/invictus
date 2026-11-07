import { base58 } from '@invictus/protocols';
import { describe, expect, it } from 'vitest';
import { walletKeyOf, walletRefOf } from './wallet.ts';

const mint = Buffer.alloc(32, 7);

describe('wallet reference', () => {
  it('names an EVM wallet in lower case and a Solana wallet in base58, and reads both back', () => {
    const evm = Buffer.from('AB'.repeat(20), 'hex');
    expect(walletRefOf('evm', evm)).toBe(`evm:0x${'ab'.repeat(20)}`);
    expect(walletKeyOf(`evm:0x${'AB'.repeat(20)}`)).toEqual({ vm: 'evm', address: evm });
    expect(walletRefOf('svm', mint)).toBe(`solana:${base58(mint)}`);
    expect(walletKeyOf(`solana:${base58(mint)}`)).toEqual({ vm: 'svm', address: mint });
  });

  it.each(['evm:0x12', `evm:${'ab'.repeat(20)}`, 'solana:0OIl', `solana:${base58(Buffer.alloc(20, 1))}`, 'evm', ''])(
    'reads %j as no wallet',
    (text) => {
      expect(walletKeyOf(text)).toBeUndefined();
    },
  );
});
