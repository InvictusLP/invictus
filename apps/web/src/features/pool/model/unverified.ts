// A token off the INVICTUS list in a swap (owner, 2026-10-28): it may be swapped once the user confirms it is
// unverified, as other swap apps ask, but never when its security has a danger check or no answer (ADR-0110).
import type { SwapQuote, TokenLookup } from '@invictus/contracts';

/** Why an unverified token cannot be used at all, in words, or null when the user may confirm it. */
export const unusableReason = (found: TokenLookup): string | null => {
  const { security } = found;
  if (security.status !== 'exact' && security.status !== 'stale')
    return 'Its security could not be checked, so it cannot be swapped';
  const danger = security.value.checks.find((check) => check.risk === 'danger');
  return danger ? `It failed the ${danger.check.replaceAll('-', ' ')} check, so it cannot be swapped` : null;
};

type Side = { address: string | null; symbol: string };

/**
 * The addresses a swap request acknowledges, and the unverified token the user has not confirmed yet, if any. Only
 * the sides the quote marks unverified are named; a side the user never confirmed stops the swap.
 */
export const acknowledgementOf = (
  quote: Pick<SwapQuote, 'unverified'>,
  sides: { pays: Side; receives: Side },
  confirmed: ReadonlySet<string>,
): { addresses: string[]; missing: string | null } => {
  const addresses: string[] = [];
  for (const side of quote.unverified) {
    const { address, symbol } = sides[side];
    if (address === null || !confirmed.has(address.toLowerCase())) return { addresses, missing: symbol };
    addresses.push(address);
  }
  return { addresses, missing: null };
};
