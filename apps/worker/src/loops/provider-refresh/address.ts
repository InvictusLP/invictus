const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** A Solana account as the text providers know it: the base58 of its 32 bytes, leading zero bytes as `1`. */
const base58 = (hex: string): string => {
  let n = BigInt(`0x${hex}`);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  const zeros = (hex.match(/^(?:00)*/)?.[0].length ?? 0) / 2;
  return '1'.repeat(zeros) + out;
};

/** A token's address in the written form of its chain's virtual machine, from the hex of its bytes. */
export const addressText = (vm: 'evm' | 'svm', hex: string): string => (vm === 'evm' ? `0x${hex}` : base58(hex));
