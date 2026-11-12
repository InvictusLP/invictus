import type { Route } from 'next';

// Links inside the app, in one place, so no screen writes a path by hand.
export const routes = {
  discover: '/',
  demo: '/demo',
  positions: '/positions',
  portfolio: '/portfolio',
  rewards: '/rewards',
  alerts: '/alerts',
  wallet: '/wallet',
  settings: '/settings',
} as const satisfies Record<string, Route>;

/** The legal texts: public pages the consent gate lets through, since an account reads them before it accepts. */
export const legalRoutes = [
  '/terms',
  '/privacy',
  '/risk',
  '/legal/terms',
  '/legal/risk',
] as const satisfies readonly Route[];

type PoolRef = { chain: string; protocol: string; variant: string; deployment: string; poolKey: { value: string } };

/** The page of one pool. The path is its whole identity, so two pools can never share a link. */
export const poolRoute = ({ chain, protocol, variant, deployment, poolKey }: PoolRef) =>
  `/pool/${[chain, protocol, variant, deployment, poolKey.value].map(encodeURIComponent).join('/')}` as Route;

/**
 * The parts of a pool's identity in a path under `/pool/`, decoded, as {@link poolRoute} wrote them; empty when the
 * path holds none or does not decode. The one pool shell reads its pool from here.
 */
export const poolPartsOf = (pathname: string): string[] => {
  if (!pathname.startsWith('/pool/')) return [];
  try {
    return pathname.slice('/pool/'.length).split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return [];
  }
};

/** The page of a pool opened by a zap: with the amount filled in, or with nothing filled in for a zap of 0. */
export const zapRoute = (pool: PoolRef, amountUsd: number) =>
  amountUsd > 0 ? (`${poolRoute(pool)}?zap=${amountUsd}` as Route) : poolRoute(pool);
