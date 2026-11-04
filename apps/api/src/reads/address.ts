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

/** The 32 bytes of a base58 Solana account, or undefined for text that is not one. */
export function fromBase58(text: string): Buffer | undefined {
  let n = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit === -1) return undefined;
    n = n * 58n + BigInt(digit);
  }
  const zeros = text.length - text.replace(/^1+/, '').length;
  const body = n === 0n ? '' : n.toString(16);
  const bytes = Buffer.from(body.padStart(body.length + (body.length % 2), '0'), 'hex');
  const all = Buffer.concat([Buffer.alloc(zeros), bytes]);
  return all.length === 32 ? all : undefined;
}
