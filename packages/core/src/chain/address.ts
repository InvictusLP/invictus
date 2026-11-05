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

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * The base58 text of bytes, as Solana writes an account: each leading zero byte is a `1`. Made for accounts (32 bytes);
 * the cost is quadratic in the length, which is fine to a few hundred bytes.
 */
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const byte of bytes) n = (n << 8n) | BigInt(byte);
  let out = '';
  for (; n > 0n; n /= 58n) out = BASE58[Number(n % 58n)] + out;
  const zeros = bytes.findIndex((byte) => byte !== 0);
  return '1'.repeat(zeros === -1 ? bytes.length : zeros) + out;
}

/**
 * The bytes of base58 text, or `undefined` when a character is outside the alphabet. The inverse of `base58`: each
 * leading `1` is a zero byte. The cost is quadratic in the length, which is fine to a few hundred characters.
 */
export function fromBase58(text: string): Uint8Array | undefined {
  let n = 0n;
  for (const char of text) {
    const digit = BASE58.indexOf(char);
    if (digit === -1) return undefined;
    n = n * 58n + BigInt(digit);
  }
  const body: number[] = [];
  for (; n > 0n; n >>= 8n) body.unshift(Number(n & 0xffn));
  const zeros = text.length - text.replace(/^1+/, '').length;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}
