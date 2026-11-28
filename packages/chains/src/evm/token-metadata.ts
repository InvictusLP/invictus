import { decodeAbiParameters, encodeFunctionData, type Hex, parseAbi } from 'viem';
import type { CallRequest, Transport } from '../transport/index.ts';
import { type Member, type MemberResult, type MulticallLimits, multicall } from './multicall.ts';

const abi = parseAbi([
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);
const FUNCTIONS = ['name', 'symbol', 'decimals'] as const;

const MAX_NAME = 100;
const MAX_SYMBOL = 40;

/** What a token says of itself on chain; a field it does not answer, or answers with something unreadable, is absent. */
export type TokenMetadata = Readonly<{ name?: string; symbol?: string; decimals?: number }>;

/** The three calls that ask a token for its name, symbol and decimals, in that order. */
export const tokenMetadataMembers = (token: Hex): Member[] =>
  FUNCTIONS.map((functionName) => ({ target: token, callData: encodeFunctionData({ abi, functionName }) }));

/** Text without control characters, trimmed, within `max` characters; anything else is no answer. */
const clean = (text: string, max: number): string | undefined => {
  const trimmed = text.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to refuse them.
  return trimmed.length > 0 && trimmed.length <= max && !/[\u0000-\u001f\u007f]/.test(trimmed) ? trimmed : undefined;
};

/**
 * A `string` answer, or the `bytes32` some old tokens (MKR) return instead: a 32-byte answer is read as text up to its
 * first zero byte. Anything that does not decode is no answer.
 */
function text(result: MemberResult, max: number): string | undefined {
  if (!result.ok) return undefined;
  if (result.data.length === 2 + 64) {
    const bytes = Buffer.from(result.data.slice(2), 'hex');
    const end = bytes.indexOf(0);
    return clean(new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, end < 0 ? 32 : end)), max);
  }
  try {
    const [value] = decodeAbiParameters([{ type: 'string' }], result.data);
    return clean(value, max);
  } catch {
    return undefined;
  }
}

/** `decimals()` as one word that fits a byte; a larger or malformed answer is no answer, never a clamp. */
function decimals(result: MemberResult): number | undefined {
  if (!result.ok || result.data.length !== 2 + 64) return undefined;
  const value = BigInt(result.data);
  return value <= 255n ? Number(value) : undefined;
}

/** The metadata the three answers of `tokenMetadataMembers` carry. O(answer bytes). */
export function parseTokenMetadata(results: readonly [MemberResult, MemberResult, MemberResult]): TokenMetadata {
  const [nameResult, symbolResult, decimalsResult] = results;
  const name = text(nameResult, MAX_NAME);
  const symbol = text(symbolResult, MAX_SYMBOL);
  const places = decimals(decimalsResult);
  return {
    ...(name === undefined ? {} : { name }),
    ...(symbol === undefined ? {} : { symbol }),
    ...(places === undefined ? {} : { decimals: places }),
  };
}

/**
 * The name, symbol and decimals of each token, in the order given, in as few `eth_call`s as the multicall limits allow
 * (3 members per token, no call per token). A token that answers nothing is `{}`.
 */
export async function readTokenMetadata(
  transport: Transport,
  channel: CallRequest['channel'],
  tokens: readonly Hex[],
  limits: MulticallLimits,
): Promise<TokenMetadata[]> {
  const answers = await multicall(transport, channel, tokens.flatMap(tokenMetadataMembers), limits);
  return tokens.map((_, i) =>
    parseTokenMetadata([answers[3 * i], answers[3 * i + 1], answers[3 * i + 2]] as [
      MemberResult,
      MemberResult,
      MemberResult,
    ]),
  );
}
