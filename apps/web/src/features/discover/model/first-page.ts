/** The default URL must match the first query, including parameter order, for the browser to reuse the preload. */
export const PAGE_SIZE = 25;
export const DEFAULT_VIEW = { tab: 'all', timeframe: '1d', sort: 'tvl', direction: 'desc' } as const;
export const firstPage = `/v1/pools?${new URLSearchParams({ ...DEFAULT_VIEW, limit: String(PAGE_SIZE) })}`;
