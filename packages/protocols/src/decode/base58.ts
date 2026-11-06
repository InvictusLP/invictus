import { base58 as codec } from '@scure/base';

/** The base58 text of bytes, as Solana writes an account: each leading zero byte is a `1`. */
export const base58 = (bytes: Uint8Array): string => codec.encode(bytes);

/** The bytes a base58 text writes, or undefined when it holds a character outside the alphabet. */
export function fromBase58(text: string): Uint8Array | undefined {
  try {
    return codec.decode(text);
  } catch {
    return undefined;
  }
}
