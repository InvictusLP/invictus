import { base58 } from '@scure/base';
import { isAddress, zeroAddress } from 'viem';
import type { Family } from './wallet-rules';

/** The bytes a base58 text stands for, or null when it is not base58. */
const decode58 = (text: string) => {
  try {
    return base58.decode(text);
  } catch {
    return null;
  }
};

/** Whether a text is a Solana address: base58 of exactly 32 bytes. */
const isSolanaAddress = (text: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text) && decode58(text)?.length === 32;

/**
 * What is wrong with an address to send to, in words, or null when funds can go there. It must be in the format
 * of the token's chain (an EVM address with a valid checksum when it is written in mixed case, or a Solana address
 * of 32 bytes), it must not be the address that burns funds, and it must not be the wallet sending.
 */
export const recipientProblem = (text: string, family: Family, from: string) => {
  const address = text.trim();
  if (address === '') return 'Paste the address of the recipient';
  const evm = isAddress(address, { strict: false });
  const solana = isSolanaAddress(address);
  if (family === 'evm') {
    if (solana) return 'This is a Solana address; this token is on an EVM chain';
    if (!evm) return 'This is not an EVM address';
    // Mixed case carries a checksum (EIP-55): a typo in it is caught here instead of losing the funds.
    if (!isAddress(address, { strict: true })) return 'The checksum of this address does not match: check it';
    if (address.toLowerCase() === zeroAddress) return 'This is the zero address: funds sent there are lost';
    if (address.toLowerCase() === from.toLowerCase()) return 'This is the wallet you are sending from';
    return null;
  }
  if (evm) return 'This is an EVM address; this token is on Solana';
  if (!solana) return 'This is not a Solana address';
  // 32 zero bytes: the system program, which no one holds.
  if (decode58(address)?.every((byte) => byte === 0)) return 'This is the system address: funds sent there are lost';
  if (address === from) return 'This is the wallet you are sending from';
  return null;
};
