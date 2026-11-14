// The cache key of every query, in one place, so two screens that read the same thing share it.
export const queryKeys = {
  pools: (filters: Record<string, string | number | undefined>) => ['pools', filters] as const,
  poolFacets: (scope: Record<string, string | number | undefined>) => ['pool-facets', scope] as const,
  // One pool, by the five parts of its link. Not under `pools`, so a reader of the list pages never mistakes it for one.
  pool: (pool: string) => ['pool', pool] as const,
  poolLive: (pool: string) => ['pool', pool, 'live'] as const,
  candles: (pool: string, interval: string) => ['pool', pool, 'candles', interval] as const,
  depth: (pool: string) => ['pool', pool, 'depth'] as const,
  poolAnalytics: (pool: string) => ['pool', pool, 'analytics'] as const,
  poolStats: (pool: string) => ['pool', pool, 'stats'] as const,
  rangeEstimate: (pool: string, range: { low: string; high: string; lookbackDays: number }) =>
    ['pool', pool, 'range-estimate', range] as const,
  network: () => ['network'] as const,
  announcements: () => ['announcements'] as const,
  // The exchange rates from USD (`GET /v1/rates`).
  fx: () => ['fx'] as const,
  search: (text: string) => ['search', text] as const,
  tokens: (chain: string, text: string) => ['tokens', chain, text] as const,
  token: (chain: string, address: string) => ['token', chain, address] as const,
  // A user's own data, under `me` and the account it belongs to: one account never reads another's from the cache,
  // and every key of an account is dropped together when it signs out (`providers/auth.tsx`).
  me: (account: string) => ['me', account] as const,
  portfolio: (account: string, view: string, params: Record<string, string>) =>
    ['me', account, 'portfolio', view, params] as const,
  wallets: (account: string) => ['me', account, 'wallets'] as const,
  approvals: (account: string, wallet: string) => ['me', account, 'wallets', wallet, 'approvals'] as const,
  positions: (account: string) => ['me', account, 'positions'] as const,
  replay: (account: string, id: string) => ['me', account, 'replay', id] as const,
  rewards: (account: string, view: string, params: Record<string, string>) =>
    ['me', account, 'rewards', view, params] as const,
  alerts: (account: string) => ['me', account, 'alerts'] as const,
  inbox: (account: string) => ['me', account, 'inbox'] as const,
  settings: (account: string) => ['me', account, 'settings'] as const,
  sessions: (account: string) => ['me', account, 'sessions'] as const,
  profile: (account: string) => ['me', account, 'profile'] as const,
  handleCheck: (account: string, kind: string, value: string) => ['me', account, 'handles', kind, value] as const,
  operation: (account: string, id: string) => ['me', account, 'operation', id] as const,
  operations: (account: string, params: Record<string, string>) => ['me', account, 'operations', params] as const,
};
