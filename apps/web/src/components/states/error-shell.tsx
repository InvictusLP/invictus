/* oxlint-disable nextjs/no-html-link-for-pages -- Root error recovery must work without the Next router. */
import type { ReactNode } from 'react';
import { LogoMark } from '@/components/identity/logo-mark';

/** A root-layout failure cannot depend on the router, auth or query provider that may have failed. */
export function ErrorShell({ children, reconnect = true }: { children: ReactNode; reconnect?: boolean }) {
  return (
    <div className="mobile-shell relative isolate flex h-dvh flex-col overflow-hidden bg-app">
      <header className="flex h-16 shrink-0 items-center gap-6 overflow-x-auto border-line border-b px-5">
        <a
          href="/"
          aria-label="Invictus, to Discover"
          className="flex shrink-0 items-center gap-2 font-semibold text-white"
        >
          <LogoMark className="size-6 fill-accent" />
          <span className="hidden md:inline">INVICTUS</span>
        </a>
        <nav aria-label="Main" className="flex items-center gap-5 text-fg-soft">
          {[
            ['/', 'Discover'],
            ['/positions/', 'Positions'],
            ['/portfolio/', 'Portfolio'],
            ['/rewards/', 'Rewards'],
          ].map(([href, label]) => (
            <a key={href} href={href} className="rounded-control transition-colors hover:text-white">
              {label}
            </a>
          ))}
        </nav>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {reconnect && (
        <footer className="flex h-8 shrink-0 items-center border-line border-t px-5 text-fg-dim text-meta">
          Reload to reconnect to the terminal
        </footer>
      )}
    </div>
  );
}
