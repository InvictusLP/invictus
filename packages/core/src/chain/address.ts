import { base58 as codec } from '@scure/base';

// The written form of an address, checked as text only. Whether it is the right contract or account is proven onchain.
export function nonzeroAddress(value: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() !== value ||
    !/^0x[0-9a-fA-F]{40}$/.test(value) ||
    /^0x0{40}$/.test(value)
  )
    throw new TypeError('Invalid nonzero EVM address');
  return value.toLowerCase();
}

export function accountText(value: string): string {
  // Lexical only: decoded width and account ownership must be verified onchain.
  if (typeof value !== 'string' || value.trim() !== value || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value))
    throw new TypeError('Invalid Solana account text');
  return value;
}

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
