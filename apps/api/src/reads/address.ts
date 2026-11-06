import { base58, fromBase58 as decodeBase58 } from '@invictus/protocols';

/** A token or pool reference as its chain writes it: `0x` hex on EVM, base58 on Solana. */
export const addressText = (caip2: string, bytes: Buffer): string =>
  caip2.startsWith('solana:') ? base58(bytes) : `0x${bytes.toString('hex')}`;

/** The 32 bytes of a base58 Solana account, or undefined for text that is not one. */
export function fromBase58(text: string): Buffer | undefined {
  const bytes = decodeBase58(text);
  return bytes?.length === 32 ? Buffer.from(bytes) : undefined;
}
