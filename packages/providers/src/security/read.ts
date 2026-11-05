import type { ChainSlug } from '@invictus/core';
import { createRatio, formatRatio, multiplyRatios, parseRatio } from '@invictus/core';
import { z } from 'zod';
import type { Answered, Deps, Reading } from '../adapters/call.ts';
import { geckoterminalTokenSecurity } from '../adapters/geckoterminal.ts';
import { goplusSecurity } from '../adapters/goplus.ts';
import { honeypotSecurity } from '../adapters/honeypot.ts';
import type { SecurityAnswer } from '../adapters/security.ts';
import { type ProviderId as AllocationId, sourcesFor } from '../allocation.ts';
import type { FieldId } from '../catalogue.ts';

/** The providers whose answer is a token's security, as the `asset.risks` source and the job name them. */
export const SECURITY_PROVIDERS = ['goplus', 'honeypot', 'geckoterminal'] as const;
export type SecurityProvider = (typeof SECURITY_PROVIDERS)[number];

const ALLOCATED_AS: Record<SecurityProvider, AllocationId> = {
  goplus: 'goplus',
  honeypot: 'honeypot-is',
  geckoterminal: 'geckoterminal',
};

const READERS: Record<
  SecurityProvider,
  (deps: Deps, chain: ChainSlug, address: string) => Promise<Answered<SecurityAnswer>>
> = { goplus: goplusSecurity, honeypot: honeypotSecurity, geckoterminal: geckoterminalTokenSecurity };

/** The fields of a token's security a provider may be asked for on a chain: the ones it owns, never a fallback's. */
const FIELDS = ['honeypot', 'taxes', 'contract-checks', 'holders', 'top-holders'] as const satisfies readonly FieldId[];
type SecurityField = (typeof FIELDS)[number];

export const ownedFields = (provider: SecurityProvider, chain: ChainSlug): readonly SecurityField[] =>
  FIELDS.filter((field) => sourcesFor(field, chain)[0] === ALLOCATED_AS[provider]);

/** The fields a provider answers on a chain as a fallback: the ones another source owns and the provider follows. */
const fallbackFields = (provider: SecurityProvider, chain: ChainSlug): readonly SecurityField[] =>
  FIELDS.filter((field) => {
    const order = sourcesFor(field, chain);
    return order[0] !== ALLOCATED_AS[provider] && order.includes(ALLOCATED_AS[provider]);
  });

/**
 * The provider whose settled "unknown" makes this one asked on a chain, for a provider that owns nothing there but
 * follows another security provider as a fallback; none where it is an owner (always asked) or follows no one.
 */
export const fallbackTo = (provider: SecurityProvider, chain: ChainSlug): SecurityProvider | undefined =>
  ownedFields(provider, chain).length > 0
    ? undefined
    : SECURITY_PROVIDERS.find(
        (owner) =>
          owner !== provider &&
          fallbackFields(provider, chain).some((field) => sourcesFor(field, chain)[0] === ALLOCATED_AS[owner]),
      );

/** What `asset.risks.findings` holds, and what the API reads back. */
export const findingsSchema = /* @__PURE__ */ z.strictObject({
  checks: z.array(z.strictObject({ check: z.string().max(40), risk: z.enum(['none', 'caution', 'danger']) })).max(16),
  holders: z.int().nonnegative().optional(),
  topHoldersPercent: z.string().max(80).optional(),
  /** Why there is no answer, for a token the provider has none for. */
  unavailable: z.string().max(200).optional(),
});
export type Findings = z.infer<typeof findingsSchema>;

/** One `asset.risks` row's content. A tax not read is null, never 0. */
export type Risk = {
  verdict: 'ok' | 'warn' | 'blocked' | 'unknown';
  buyTaxBps: number | null;
  sellTaxBps: number | null;
  findings: Findings;
};

const BPS_PER_PERCENT = createRatio(100n, 1n);
const MAX_BPS = 10_000;

/** Percent text as whole basis points, rounded up: a tax is never understated. */
const bps = (percent: string | undefined): number | null =>
  percent === undefined
    ? null
    : Math.min(MAX_BPS, Number(formatRatio(multiplyRatios(parseRatio(percent), BPS_PER_PERCENT), 0, 'ceil')));

/** Keeps only what the provider owns on the chain. */
const owned = (answer: SecurityAnswer, fields: readonly SecurityField[]): SecurityAnswer => {
  const has = (field: SecurityField) => fields.includes(field);
  const out: SecurityAnswer = {
    checks: answer.checks.filter(({ check }) => (check === 'honeypot' ? has('honeypot') : has('contract-checks'))),
  };
  if (has('taxes')) {
    if (answer.buyTaxPercent !== undefined) out.buyTaxPercent = answer.buyTaxPercent;
    if (answer.sellTaxPercent !== undefined) out.sellTaxPercent = answer.sellTaxPercent;
  }
  if (has('holders') && answer.holders !== undefined) out.holders = answer.holders;
  if (has('top-holders') && answer.topHoldersPercent !== undefined) out.topHoldersPercent = answer.topHoldersPercent;
  return out;
};

/** What execution reads: any danger blocks, any caution warns, checks all clear pass, no check is unknown. */
const verdictOf = (checks: SecurityAnswer['checks']): Risk['verdict'] =>
  checks.some((c) => c.risk === 'danger')
    ? 'blocked'
    : checks.some((c) => c.risk === 'caution')
      ? 'warn'
      : checks.length > 0
        ? 'ok'
        : 'unknown';

export const toRisk = (answer: SecurityAnswer): Risk => ({
  verdict: verdictOf(answer.checks),
  buyTaxBps: bps(answer.buyTaxPercent),
  sellTaxBps: bps(answer.sellTaxPercent),
  findings: {
    checks: answer.checks,
    ...(answer.holders === undefined ? {} : { holders: answer.holders }),
    ...(answer.topHoldersPercent === undefined ? {} : { topHoldersPercent: answer.topHoldersPercent }),
  },
});

/** Whether the provider is asked about tokens on the chain at all. */
export const asks = (provider: SecurityProvider, chain: ChainSlug): boolean => ownedFields(provider, chain).length > 0;

/** One provider's read of one token, cut to the fields it owns on the chain and shaped as a risk row. */
export const readSecurity = async (
  deps: Deps,
  provider: SecurityProvider,
  chain: ChainSlug,
  address: string,
): Promise<Answered<Risk>> => {
  const own = ownedFields(provider, chain);
  const fields = own.length > 0 ? own : fallbackFields(provider, chain);
  if (fields.length === 0)
    return { reading: { unavailable: 'provider owns no security field on this chain' }, cost: 0 };
  const { reading, cost } = await READERS[provider](deps, chain, address);
  if ('unavailable' in reading) return { reading, cost };
  const kept = owned(reading.value, fields);
  const risk: Reading<Risk> = { ...reading, value: toRisk(kept) };
  return { reading: risk, cost };
};
