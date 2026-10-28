import { ChartPie, Compass, Gift, type LucideIcon, SquareChartGantt } from 'lucide-react';
import type { Route } from 'next';
import { routes } from '@/lib/routes';

export type NavItem = {
  label: string;
  href: Route;
  icon: LucideIcon /** Paths that belong to this item. */;
  match: string[];
  /** The query parameter that holds the page's subnav tab, so the menu opens the tab last chosen there. */
  tab?: string;
};

// The menu, decided in D22 (docs/decisions.md). A pool or a token page is part of Discover.
export const NAV_ITEMS: NavItem[] = [
  {
    label: 'Discover',
    href: routes.discover,
    icon: Compass,
    match: ['/pool', '/token'],
    tab: 'tab',
  },
  {
    label: 'Positions',
    href: routes.positions,
    icon: SquareChartGantt,
    match: ['/positions'],
    tab: 'state',
  },
  {
    label: 'Portfolio',
    href: routes.portfolio,
    icon: ChartPie,
    match: ['/portfolio', '/wallet'],
    tab: 'tab',
  },
  { label: 'Rewards', href: routes.rewards, icon: Gift, match: ['/rewards'], tab: 'view' },
];

/** True when the path is the item's own page or one that belongs to it. */
export const isActive = (item: NavItem, pathname: string) =>
  pathname === item.href || item.match.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
