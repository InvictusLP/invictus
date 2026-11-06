import { base58 } from '@invictus/protocols';

/** A token's address in the written form of its chain's virtual machine, from the hex of its bytes. */
export const addressText = (vm: 'evm' | 'svm', hex: string): string =>
  vm === 'evm' ? `0x${hex}` : base58(Buffer.from(hex, 'hex'));
