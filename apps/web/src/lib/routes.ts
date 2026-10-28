import type { Route } from 'next';
import { routeChain } from './chain-routes.ts';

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

type PoolRef = { chain: string; protocol: string; variant: string; deployment: string; poolKey: { value: string } };

/** The page of one pool. The path is its whole identity, so two pools can never share a link. */
export const poolRoute = ({ chain, protocol, variant, deployment, poolKey }: PoolRef) =>
  `/pool/${[routeChain(chain), protocol, variant, deployment, poolKey.value].map(encodeURIComponent).join('/')}` as Route;

/** The page of a pool opened by a zap: with the amount filled in, or with nothing filled in for a zap of 0. */
export const zapRoute = (pool: PoolRef, amountUsd: number) =>
  amountUsd > 0 ? (`${poolRoute(pool)}?zap=${amountUsd}` as Route) : poolRoute(pool);
