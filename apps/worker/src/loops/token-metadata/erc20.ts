import type { Member, MemberResult } from '@invictus/chains';
import { decodeAbiParameters, type Hex, hexToBytes } from 'viem';

/** The selectors of `decimals()`, `symbol()` and `name()`. */
const SELECTORS = ['0x313ce567', '0x95d89b41', '0x06fdde03'] as const;
export const MEMBERS_PER_TOKEN = SELECTORS.length;

/** The limits of the stored columns; a longer text is refused, never cut. */
const SYMBOL_MAX = 64;
const NAME_MAX = 128;
/** The widest decimals the column holds. */
const DECIMALS_MAX = 36;

/** The three calls that read one token's own description. */
export const callsOf = (address: string): Member[] =>
  SELECTORS.map((callData) => ({ target: `0x${address}` as Hex, callData }));

export type Erc20Facts = Readonly<{ decimals: number; symbol: string | null; name: string | null }>;

/** Text a token declares about itself is untrusted: valid UTF-8, no control character, within the column. */
const clean = (text: string, max: number): string | null => {
  const trimmed = text.trim();
  return trimmed.length === 0 || [...trimmed].length > max || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed) ? null : trimmed;
};

/** An ABI `string`, or the legacy `bytes32` some old tokens return (the text ends at the first zero byte). */
const textOf = (result: MemberResult | undefined, max: number): string | null => {
  if (result === undefined || !result.ok) return null;
  const bytes = hexToBytes(result.data);
  try {
    if (bytes.length === 32) {
      const end = bytes.indexOf(0);
      return clean(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end === -1 ? 32 : end)), max);
    }
    const [text] = decodeAbiParameters([{ type: 'string' }], result.data);
    return clean(text, max);
  } catch {
    return null;
  }
};

/**
 * The facts of one token from its three results (decimals, symbol, name). Decimals are one word within the column's
 * range; without them the token is unreadable and nothing is stored for it, so the figure stays unavailable.
 */
export const factsOf = (
  results: readonly [MemberResult | undefined, MemberResult | undefined, MemberResult | undefined],
): Erc20Facts | undefined => {
  const [decimals, symbol, name] = results;
  if (decimals === undefined || !decimals.ok || decimals.data.length !== 66) return undefined;
  const value = BigInt(decimals.data);
  if (value > BigInt(DECIMALS_MAX)) return undefined;
  return { decimals: Number(value), symbol: textOf(symbol, SYMBOL_MAX), name: textOf(name, NAME_MAX) };
};
