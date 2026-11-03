import { type Amount, addAmounts, type ChainId, type TokenIdentity } from '@invictus/core';

export const TRUST_TIERS = ['trusted', 'community_verified', 'unknown', 'suspect'] as const;
export type TrustTier = (typeof TRUST_TIERS)[number];
export type Issuance = 'canonical' | 'bridged';

/** A token, or the chain's native coin, which has its own reference and is never a zero address. */
export type AssetRef = TokenIdentity | Readonly<{ kind: 'native'; chain: ChainId }>;

/** What the reviewed registry says of a token; nothing else sets a tier. */
export type Listing = Readonly<{ tier: TrustTier; reason: string; issuance: Issuance | null }>;

export type TokenRow = Readonly<{
  token: TokenIdentity;
  trustTier: TrustTier;
  tierReason: string;
  issuance: Issuance | null;
}>;

/** The chain-qualified key of an asset: the same token on two chains, or a native coin and its wrapper, differ. */
export function assetKey(asset: AssetRef): string {
  return `${asset.chain}/${asset.kind}:${'value' in asset ? foldValue(asset.chain, asset.value) : 'native'}`;
}

/** EVM addresses compare without case; Solana accounts are base58 and case-sensitive. */
export function foldValue(chain: string, value: string): string {
  return chain.startsWith('eip155:') ? value.toLowerCase() : value;
}

/** The tier comes from the registry only, never from a symbol or a name; an unlisted token is `unknown`. */
export function trustOf(token: TokenIdentity, listings: ReadonlyMap<string, Listing>): Omit<TokenRow, 'token'> {
  const listing = listings.get(assetKey(token));
  return listing
    ? { trustTier: listing.tier, tierReason: listing.reason, issuance: listing.issuance }
    : { trustTier: 'unknown', tierReason: 'first_seen', issuance: null };
}

/** Rows for the tokens not yet known, once each. O(n). */
export function firstSightRows(
  tokens: readonly TokenIdentity[],
  known: ReadonlySet<string>,
  listings: ReadonlyMap<string, Listing>,
): TokenRow[] {
  const rows = new Map<string, TokenRow>();
  for (const token of tokens) {
    const key = assetKey(token);
    if (!known.has(key) && !rows.has(key)) rows.set(key, { token, ...trustOf(token, listings) });
  }
  return [...rows.values()];
}

/**
 * Totals per asset. Only identical assets add: a native coin and its wrapped twin, or a canonical and a bridged token,
 * stay separate lines. O(n).
 */
export function sumHoldings(holdings: readonly { asset: AssetRef; amount: Amount }[]): Map<string, Amount> {
  const totals = new Map<string, Amount>();
  for (const { asset, amount } of holdings) {
    const key = assetKey(asset);
    const total = totals.get(key);
    totals.set(key, total ? addAmounts(total, amount) : amount);
  }
  return totals;
}
