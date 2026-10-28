'use client';

import type { ReactNode } from 'react';
import { chainOf, explorerOf } from '@/components/identity/registry';
import { Tooltip } from '@/components/ui/tooltip';
import { usePreferences } from '@/providers/preferences';

/** The explorer the user chose for a chain (Settings), or the chain's default; undefined for a chain with none. */
export function useExplorer(chain: string) {
  const { explorers } = usePreferences();
  const known = chainOf(chain);
  return known ? explorerOf(known.id, explorers[known.id]) : undefined;
}

/**
 * A value that opens its page in the explorer when pressed, in a new tab, with no icon beside it (owner, 2026-10-22:
 * the traders and transactions of Activities and History); it lights on hover. Without a page, the value alone.
 */
export function ExplorerLink({
  href,
  what,
  tip = 'Open in the explorer',
  children,
}: {
  href: string | undefined;
  what: string;
  tip?: string;
  children: ReactNode;
}) {
  if (!href) return <>{children}</>;
  return (
    <Tooltip content={tip}>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${what} in the explorer`}
        className="whitespace-nowrap underline-offset-4 transition-colors duration-200 ease-ui hover:text-white hover:underline"
      >
        {children}
      </a>
    </Tooltip>
  );
}
