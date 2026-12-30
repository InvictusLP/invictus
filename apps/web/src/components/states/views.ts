import {
  Bell,
  CalendarDays,
  ChartColumn,
  ChartPie,
  Gift,
  History,
  Layers,
  type LucideIcon,
  Target,
  Wallet,
} from 'lucide-react';
import type { SkeletonVariant } from './content-skeleton.tsx';

type View = {
  Icon: LucideIcon;
  /** What a session opens here, as the signed-out view names it. */
  title: string;
  /** What is loading or could not be loaded, for a screen reader. */
  name: string;
  skeleton: SkeletonVariant;
};

/** The views that belong to an account. A view is chosen by its key, never by the words of a sentence. */
export const VIEWS = {
  alerts: { Icon: Bell, title: 'Range and account alerts', name: 'Alerts', skeleton: 'rows' },
  positions: { Icon: Layers, title: 'Your positions', name: 'Positions', skeleton: 'positions' },
  portfolio: { Icon: ChartPie, title: 'Your portfolio', name: 'Portfolio', skeleton: 'dashboard' },
  performance: { Icon: ChartColumn, title: 'Your results', name: 'Results', skeleton: 'performance' },
  calendar: { Icon: CalendarDays, title: 'Your daily results', name: 'Daily results', skeleton: 'calendar' },
  wallets: { Icon: Wallet, title: 'Your wallets', name: 'Wallets', skeleton: 'wallets' },
  rewards: { Icon: Gift, title: 'Your rewards', name: 'Rewards', skeleton: 'rewards' },
  orders: { Icon: Target, title: 'Your orders', name: 'Orders', skeleton: 'rows' },
  history: { Icon: History, title: 'Your history', name: 'History', skeleton: 'rows' },
} as const satisfies Record<string, View>;

export type ViewKey = keyof typeof VIEWS;
