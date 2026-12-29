'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Suspense } from 'react';
import { Wordmark } from '@/components/identity/wordmark';
import { Tooltip } from '@/components/ui/tooltip';
import { InboxMenu } from '@/features/alerts/components/inbox-menu';
import { useMediaQuery } from '@/hooks';
import { routes } from '@/lib/routes';
import { useAccountId } from '@/providers/auth';
import { NavLinks } from './nav-links';
import { Search } from './search';
import { TerminalMenu } from './terminal-menu.tsx';

const AccountMenu = dynamic(() => import('./account-menu').then((module) => module.AccountMenu));
const BalancePill = dynamic(() => import('./balance-pill').then((m) => m.BalancePill));
const ChainSelector = dynamic(() => import('./chain-selector').then((m) => m.ChainSelector));
const QuickSettings = dynamic(() => import('./quick-settings').then((m) => m.QuickSettings));

/** The top bar: the logo, the menu, search, the chain filter, quick settings, notifications, the balance and the wallet (DESIGN.md 7, Top bar). */
export function TopBar() {
  const account = useAccountId();
  const wide = useMediaQuery('(width >= 1024px)');
  return (
    <header className="flex h-16 shrink-0 items-center gap-2 border-line border-b px-3 lg:gap-5 lg:px-5">
      <Tooltip content="Discover" side="bottom">
        <Link
          prefetch={false}
          href={routes.discover}
          aria-label="Invictus, to Discover"
          className="flex shrink-0 items-center rounded-control"
        >
          <Wordmark />
        </Link>
      </Tooltip>
      <NavLinks />
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1 lg:gap-2">
        <div className="search-slot min-w-20 flex-1 lg:max-w-64">
          <Search />
        </div>
        {/* The filter reads the URL, which a prerendered page does not have. */}
        <TerminalMenu />
        <div className="flex shrink-0 items-center gap-1 lg:gap-2">
          {/* On a phone the chain filter and quick settings are rows of the menu, so the bar keeps four targets and a
              wide search. */}
          <div className="hidden items-center gap-2 lg:flex">
            {wide ? (
              <Suspense fallback={null}>
                <ChainSelector />
              </Suspense>
            ) : null}
            {wide ? <QuickSettings /> : null}
          </div>
          <InboxMenu />
          {wide && account ? <BalancePill /> : null}
          <div className="hidden lg:block">{wide ? <AccountMenu /> : null}</div>
        </div>
      </div>
    </header>
  );
}
