/** How the answers for one field are combined; `resolve` applies it. */
export const POLICIES = ['first', 'cross-check', 'per-check', 'range', 'exact-count'] as const;
export type Policy = (typeof POLICIES)[number];

/** Where a contract field is read: the schema, then the field in it (none: the schema as a whole). */
type ContractPath =
  `${'tokenSecurity' | 'tokenPage' | 'poolStats' | 'poolSummary' | 'exchangeRates' | 'candle'}${'' | `.${string}`}`;

export type FieldSpec = {
  scope: 'token' | 'pool' | 'global';
  unit: 'flag' | 'count' | 'percent' | 'usd' | 'text' | 'time' | 'rate' | 'candles';
  contract: ContractPath;
  policy: Policy;
  /** The age past which a value is `stale`; a setting overrides this default. Null: history never goes stale. */
  defaultMaxAgeS: number | null;
};

/** Every third-party field INVICTUS reads. A field our own chain data carries is listed too, with `chain` as owner. */
export const CATALOGUE = {
  traders: {
    scope: 'pool',
    unit: 'count',
    contract: 'poolStats.traders24h',
    policy: 'exact-count',
    defaultMaxAgeS: 7_200,
  },
  'price-cross-check': {
    scope: 'token',
    unit: 'usd',
    contract: 'poolSummary.priceUsd',
    policy: 'cross-check',
    defaultMaxAgeS: 300,
  },
  'candles-recent': { scope: 'pool', unit: 'candles', contract: 'candle', policy: 'range', defaultMaxAgeS: null },
  'candles-old': { scope: 'pool', unit: 'candles', contract: 'candle', policy: 'range', defaultMaxAgeS: null },
  honeypot: {
    scope: 'token',
    unit: 'flag',
    contract: 'tokenSecurity.checks',
    policy: 'per-check',
    defaultMaxAgeS: 604_800,
  },
  taxes: {
    scope: 'token',
    unit: 'percent',
    contract: 'tokenSecurity.buyTaxPercent',
    policy: 'first',
    defaultMaxAgeS: 604_800,
  },
  'contract-checks': {
    scope: 'token',
    unit: 'flag',
    contract: 'tokenSecurity.checks',
    policy: 'per-check',
    defaultMaxAgeS: 604_800,
  },
  'security-extras': {
    scope: 'token',
    unit: 'flag',
    contract: 'tokenSecurity.checks',
    policy: 'per-check',
    defaultMaxAgeS: 604_800,
  },
  holders: {
    scope: 'token',
    unit: 'count',
    contract: 'tokenSecurity.holders',
    policy: 'first',
    defaultMaxAgeS: 86_400,
  },
  'top-holders': {
    scope: 'token',
    unit: 'percent',
    contract: 'tokenSecurity.topHoldersPercent',
    policy: 'first',
    defaultMaxAgeS: 86_400,
  },
  'locked-liquidity': {
    scope: 'pool',
    unit: 'percent',
    contract: 'tokenSecurity.lockedLiquidityPercent',
    policy: 'first',
    defaultMaxAgeS: 86_400,
  },
  description: {
    scope: 'token',
    unit: 'text',
    contract: 'tokenPage.description',
    policy: 'first',
    defaultMaxAgeS: 604_800,
  },
  links: { scope: 'token', unit: 'text', contract: 'tokenPage.links', policy: 'first', defaultMaxAgeS: 604_800 },
  'token-created': {
    scope: 'token',
    unit: 'time',
    contract: 'poolSummary.tokenCreatedAt',
    policy: 'first',
    defaultMaxAgeS: null,
  },
  launchpad: {
    scope: 'token',
    unit: 'text',
    contract: 'tokenPage.launchpad',
    policy: 'first',
    defaultMaxAgeS: 604_800,
  },
  'solana-price': {
    scope: 'token',
    unit: 'usd',
    contract: 'poolSummary.priceUsd',
    policy: 'first',
    defaultMaxAgeS: 60,
  },
  'fiat-rates': {
    scope: 'global',
    unit: 'rate',
    contract: 'exchangeRates.rates',
    policy: 'first',
    defaultMaxAgeS: 172_800,
  },
} as const satisfies Record<string, FieldSpec>;

export type FieldId = keyof typeof CATALOGUE;
export const FIELD_IDS = Object.keys(CATALOGUE) as FieldId[];
