import { base58 } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { EnvError, parseFeeAddresses } from './index.ts';

const EVM = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const SOLANA = base58.encode(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const PAYOUT = base58.encode(Uint8Array.from({ length: 32 }, (_, i) => 32 - i));

const failed = (source: Record<string, string>): readonly string[] => {
  try {
    parseFeeAddresses(source);
  } catch (error) {
    if (error instanceof EnvError) return error.variables;
  }
  return [];
};

describe('parseFeeAddresses', () => {
  it('has no address and so no fees when nothing is set', () => {
    expect(parseFeeAddresses({})).toEqual({});
  });

  it('treats an empty value as unset', () => {
    expect(parseFeeAddresses({ FEE_ADDRESS_EVM: '', FEE_ADDRESS_SOLANA: '', PAYOUT_ADDRESS_SOLANA: '' })).toEqual({});
    expect(parseFeeAddresses({ FEE_ADDRESS_EVM: EVM, FEE_ADDRESS_SOLANA: '' })).toEqual({ evm: EVM });
  });

  it('reads each address that is set', () => {
    expect(
      parseFeeAddresses({ FEE_ADDRESS_EVM: EVM, FEE_ADDRESS_SOLANA: SOLANA, PAYOUT_ADDRESS_SOLANA: PAYOUT }),
    ).toEqual({ evm: EVM, solana: SOLANA, payout: PAYOUT });
    expect(parseFeeAddresses({ FEE_ADDRESS_EVM: EVM })).toEqual({ evm: EVM });
  });

  it('refuses an EVM address that is not in its exact checksum form, or is the zero address', () => {
    expect(failed({ FEE_ADDRESS_EVM: EVM.toLowerCase() })).toEqual(['FEE_ADDRESS_EVM']);
    expect(failed({ FEE_ADDRESS_EVM: EVM.replace('5aAe', '5AaE') })).toEqual(['FEE_ADDRESS_EVM']);
    expect(failed({ FEE_ADDRESS_EVM: `0x${'0'.repeat(40)}` })).toEqual(['FEE_ADDRESS_EVM']);
  });

  it('refuses a Solana account that is not 32 bytes of base58, or is all zero', () => {
    expect(failed({ FEE_ADDRESS_SOLANA: base58.encode(new Uint8Array(31).fill(1)) })).toEqual(['FEE_ADDRESS_SOLANA']);
    expect(failed({ FEE_ADDRESS_SOLANA: '1'.repeat(32) })).toEqual(['FEE_ADDRESS_SOLANA']);
    expect(failed({ PAYOUT_ADDRESS_SOLANA: 'not base58 0OIl' })).toEqual(['PAYOUT_ADDRESS_SOLANA']);
  });

  it('refuses a payout wallet equal to the fee address', () => {
    expect(failed({ FEE_ADDRESS_SOLANA: SOLANA, PAYOUT_ADDRESS_SOLANA: SOLANA }).slice().sort()).toEqual([
      'FEE_ADDRESS_SOLANA',
      'PAYOUT_ADDRESS_SOLANA',
    ]);
  });

  it('names the variables and never what they held', () => {
    expect(() => parseFeeAddresses({ FEE_ADDRESS_EVM: 'hunter2' })).toThrow('Fee addresses invalid: FEE_ADDRESS_EVM');
    try {
      parseFeeAddresses({ FEE_ADDRESS_EVM: 'hunter2' });
    } catch (error) {
      expect((error as Error).message).not.toContain('hunter2');
    }
  });
});
