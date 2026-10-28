// The last pools a user opened, kept in this browser so the search can offer them again with one press. With what
// names a pool, the figures that do not depend on a timeframe are kept as they were when it was viewed (owner,
// 2026-10-15: the rows show figures, as a search does); the search marks them as old once they are. Volume and APR
// are left out: the list reads them over the timeframe chosen, so a stored one could not say which. Like every text
// read back from storage, it is checked before it is shown: storage is not trusted.
import { poolSummaryObject, unixSeconds } from '@/internal/schemas/public';

const KEY = 'invictus:recent-pools';
/** How many pools are kept (owner, 2026-10-15: the last ten). */
const MOST = 10;

const recentPoolSchema = poolSummaryObject
  .pick({
    identity: true,
    base: true,
    quote: true,
    feePercent: true,
    spacing: true,
    launchpad: true,
    hook: true,
    tags: true,
    priceUsd: true,
    marketCapUsd: true,
    createdAt: true,
    tokenCreatedAt: true,
    tvlUsd: true,
  })
  .extend({ viewedAt: unixSeconds });

export type RecentPool = ReturnType<typeof recentPoolSchema.parse>;

const keyOf = (pool: Pick<RecentPool, 'identity'>) =>
  [
    pool.identity.chain,
    pool.identity.protocol,
    pool.identity.variant,
    pool.identity.deployment,
    pool.identity.poolKey.value,
  ].join('/');

/** The pools in a stored text: only valid ones, each once, the newest first, ten at most. */
export const readRecentPools = (stored: string | null): RecentPool[] => {
  if (!stored || stored.length > 64_000) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    return parsed
      .flatMap((item) => {
        const pool = recentPoolSchema.safeParse(item);
        return pool.success ? [pool.data] : [];
      })
      .filter((pool) => !seen.has(keyOf(pool)) && seen.add(keyOf(pool)))
      .slice(0, MOST);
  } catch {
    return [];
  }
};

/** The list with one pool put first, as viewed now, with what names it and its figures that need no timeframe. */
export const withRecentPool = (
  recent: readonly RecentPool[],
  pool: Omit<RecentPool, 'viewedAt'>,
  viewedAt: number,
): RecentPool[] => {
  const kept = recentPoolSchema.safeParse({
    identity: pool.identity,
    base: pool.base,
    quote: pool.quote,
    feePercent: pool.feePercent,
    spacing: pool.spacing,
    launchpad: pool.launchpad,
    hook: pool.hook,
    tags: pool.tags,
    priceUsd: pool.priceUsd,
    marketCapUsd: pool.marketCapUsd,
    createdAt: pool.createdAt,
    tokenCreatedAt: pool.tokenCreatedAt,
    tvlUsd: pool.tvlUsd,
    viewedAt,
  });
  if (!kept.success) return [...recent];
  return [kept.data, ...recent.filter((other) => keyOf(other) !== keyOf(kept.data))].slice(0, MOST);
};

export const loadRecentPools = (): RecentPool[] => {
  try {
    return readRecentPools(window.localStorage.getItem(KEY));
  } catch {
    return [];
  }
};

export const saveRecentPools = (recent: readonly RecentPool[]) => {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(recent));
  } catch {
    // Storage is off or full: the list lives for this page only.
  }
};

/** Remembers a pool as viewed now, as it is opened: from the pool list, the search or a zap. */
export const rememberPoolView = (pool: Omit<RecentPool, 'viewedAt'>) =>
  saveRecentPools(withRecentPool(loadRecentPools(), pool, Math.floor(Date.now() / 1000)));
