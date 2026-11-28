import type { ChainSlug } from '@invictus/core';
import { formatRatio, parseRatio } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import type { SecurityAnswer } from './security.ts';

const BASE = 'https://api.rugcheck.xyz/v1/tokens';
const PERCENT_DECIMALS = 6;

const summary = z.object({
  risks: z
    .array(z.object({ name: z.string().max(200), level: z.string().max(40) }))
    .max(100)
    .optional(),
  // The share of the liquidity that is locked, in percent; read as the text the provider wrote.
  lpLockedPct: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,30})?$/)
    .optional(),
});

/** The risks RugCheck names in its answers that are one of our checks, and how severe each is for us. */
const KNOWN: Readonly<Record<string, SecurityAnswer['checks'][number]>> = {
  'Mutable metadata': { check: 'metadata-mutable', risk: 'caution' },
};

/**
 * RugCheck's summary of a Solana token: the risks it names that are one of our checks, and the share of liquidity it
 * reports locked. Off by default until a person has read its terms (`DISABLED_BY_DEFAULT`), so nothing asks it yet.
 *
 * A risk list that does not name a check proves nothing about it, so a check is never `none` from this provider; a name
 * this adapter has not met in a recorded answer is left out, not guessed. A locked share of 0 is also what the provider
 * answers for a token it knows no liquidity of, so a zero is left out rather than read as "nothing locked".
 */
export const rugcheckSecurity = async (
  deps: Deps,
  chain: ChainSlug,
  mint: string,
): Promise<Answered<SecurityAnswer>> => {
  if (chain !== 'solana') return { reading: { unavailable: 'provider covers Solana only' }, cost: 0 };
  const fetched = await callJson(deps, `${BASE}/${encodeURIComponent(mint)}/report/summary`, summary, {
    numbersAsText: true,
  });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { risks, lpLockedPct } = fetched.body;
  const checks = (risks ?? []).flatMap((risk) => KNOWN[risk.name] ?? []);
  const locked = lpLockedPct === undefined ? undefined : parseRatio(lpLockedPct);
  const lockedLiquidityPercent =
    locked !== undefined && locked.numerator > 0n ? formatRatio(locked, PERCENT_DECIMALS, 'floor') : undefined;
  if (checks.length === 0 && lockedLiquidityPercent === undefined)
    return { reading: { unavailable: 'provider has no figure for the token' }, cost: 1 };
  return {
    reading: {
      value: { checks, ...(lockedLiquidityPercent === undefined ? {} : { lockedLiquidityPercent }) },
      source: 'rugcheck',
      observedAt: deps.now(),
    },
    cost: 1,
  };
};
