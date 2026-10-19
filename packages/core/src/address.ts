import { base58 } from '@scure/base';
import type { Brand } from './brand.ts';

/** An EVM address, lowercase. Checksums are checked where keccak is available, in `chains`. */
export type EvmAddress = Brand<string, 'EvmAddress'>;
/** A Solana address: base58 of 32 bytes. */
export type SolanaAddress = Brand<string, 'SolanaAddress'>;

const EVM = /^0x[0-9a-fA-F]{40}$/;

export function parseEvmAddress(text: string): EvmAddress {
  if (!EVM.test(text)) throw new SyntaxError(`not an EVM address: ${JSON.stringify(text)}`);
  return text.toLowerCase() as EvmAddress;
}

export function parseSolanaAddress(text: string): SolanaAddress {
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(text);
  } catch {
    throw new SyntaxError(`not a Solana address: ${JSON.stringify(text)}`);
  }
  if (bytes.length !== 32) throw new SyntaxError(`not a Solana address: ${JSON.stringify(text)}`);
  return text as SolanaAddress;
}
