import { CHAIN_SLUGS, type ChainSlug } from '@invictus/core';
import type { FieldId } from './catalogue.ts';

export type ProviderId =
  | 'dexscreener'
  | 'geckoterminal'
  | 'codex'
  | 'goplus'
  | 'honeypot-is'
  | 'rugcheck'
  | 'jupiter'
  | 'mobula'
  | 'trust-wallet'
  | 'token-lists'
  | 'onchain-metadata'
  | 'coinmarketcap'
  | 'exchangerate-api'
  | 'frankfurter'
  | 'exchange-api';

/** `chain` is our own data (receipts, registry, reads): what it carries is never bought from a provider. */
export type Source = ProviderId | 'chain';

/**
 * Who answers a field on a chain: the first source is the owner, the rest are asked only when the one before fails or
 * has no answer for the item, never in parallel. `none` states why nobody is asked.
 */
export type Rule = { order: readonly [Source, ...Source[]] } | { none: string };

/**
 * Providers switched off: nothing depends on them and their rules fall to the next source. Mobula is not contracted;
 * RugCheck stays off until its terms allow use by a server, so its Solana checks are unavailable, not read.
 */
export const DISABLED_BY_DEFAULT: readonly ProviderId[] = ['mobula', 'rugcheck'];

const everywhere = (rule: Rule): Record<ChainSlug, Rule> =>
  Object.fromEntries(CHAIN_SLUGS.map((c) => [c, rule])) as Record<ChainSlug, Rule>;
const by = (rules: Partial<Record<ChainSlug, Rule>>, rest: Rule): Record<ChainSlug, Rule> =>
  Object.fromEntries(CHAIN_SLUGS.map((c) => [c, rules[c] ?? rest])) as Record<ChainSlug, Rule>;
const order = (...sources: [Source, ...Source[]]): Rule => ({ order: sources });
const none = (reason: string): Rule => ({ none: reason });

/** Chains where Trust Wallet's assets repository has the token. */
const TRUST_WALLET = ['ethereum', 'bsc', 'base', 'solana'] as const satisfies readonly ChainSlug[];
const display = (chain: ChainSlug): Rule =>
  order(
    'token-lists',
    ...(TRUST_WALLET.some((c) => c === chain) ? (['trust-wallet'] as const) : []),
    'onchain-metadata',
    ...(chain === 'solana' ? (['jupiter'] as const) : []),
    'coinmarketcap',
    'geckoterminal',
    'codex',
  );
const displayRules = Object.fromEntries(CHAIN_SLUGS.map((c) => [c, display(c)])) as Record<ChainSlug, Rule>;

export const ALLOCATION: Record<FieldId, Record<ChainSlug, Rule>> = {
  traders: by(
    { ethereum: order('chain', 'codex'), base: order('chain', 'codex'), hyperevm: order('chain', 'codex') },
    order('codex', 'geckoterminal'),
  ),
  'price-cross-check': everywhere(order('dexscreener', 'geckoterminal')),
  'candles-recent': everywhere(order('geckoterminal', 'codex')),
  'candles-old': everywhere(order('codex')),
  honeypot: by(
    {
      ethereum: order('honeypot-is', 'goplus'),
      bsc: order('honeypot-is', 'goplus'),
      base: order('honeypot-is', 'goplus'),
      hyperevm: order('geckoterminal', 'mobula'),
    },
    order('goplus', 'geckoterminal'),
  ),
  taxes: by(
    {
      ethereum: order('honeypot-is', 'goplus'),
      bsc: order('honeypot-is', 'goplus'),
      base: order('honeypot-is', 'goplus'),
      hyperevm: none('no provider reads taxes on HyperEVM; they stay unavailable (not read)'),
    },
    order('goplus'),
  ),
  'contract-checks': by({ hyperevm: order('mobula', 'chain') }, order('goplus')),
  'security-extras': by({ solana: order('rugcheck') }, none('rug score and LP lock exist for Solana only')),
  holders: by({ hyperevm: order('geckoterminal') }, order('goplus', 'geckoterminal')),
  'top-holders': by({ hyperevm: order('geckoterminal') }, order('goplus', 'geckoterminal')),
  'locked-liquidity': by({ solana: order('geckoterminal') }, order('geckoterminal', 'goplus')),
  description: displayRules,
  links: displayRules,
  'token-created': by({ solana: order('jupiter', 'codex') }, order('chain')),
  launchpad: by(
    { solana: order('chain', 'jupiter'), bsc: order('chain', 'goplus', 'geckoterminal') },
    order('chain', 'geckoterminal'),
  ),
  'solana-price': by({ solana: order('jupiter') }, none('priced from our own reference routes')),
  'fiat-rates': everywhere(order('exchangerate-api', 'frankfurter', 'exchange-api')),
};

/** The sources to ask for a field on a chain, owner first, without the disabled ones; empty: nobody can be asked. */
export const sourcesFor = (
  field: FieldId,
  chain: ChainSlug,
  disabled: readonly ProviderId[] = DISABLED_BY_DEFAULT,
): readonly Source[] => {
  const rule = ALLOCATION[field][chain];
  return 'order' in rule ? rule.order.filter((source) => source === 'chain' || !disabled.includes(source)) : [];
};
