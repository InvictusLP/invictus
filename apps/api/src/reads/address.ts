const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** A Solana account in base58, from its 32 bytes. */
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let out = '';
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  const zeros = bytes.findIndex((byte) => byte !== 0);
  return '1'.repeat(zeros === -1 ? bytes.length : zeros) + out;
}

/** A token or pool reference as its chain writes it: `0x` hex on EVM, base58 on Solana. */
export const addressText = (caip2: string, bytes: Buffer): string =>
  caip2.startsWith('solana:') ? base58(bytes) : `0x${bytes.toString('hex')}`;
