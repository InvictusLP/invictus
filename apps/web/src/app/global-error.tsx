'use client';

import './globals.css';
import { useEffect } from 'react';
import { errorCase, statusCase } from '@/api/error-cases';
import { ErrorShell } from '@/components/states/error-shell.tsx';

// Replaces the root layout when the layout itself fails, so it brings its own html, body and stylesheet, and uses
// nothing of the app that could be what failed: no provider, no router link, no component with state. The fonts of
// the layout are not loaded here; the stylesheet falls back to the system's.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // The failure as its standard case. A failure of the whole app with no other cause is a 500.
  const thrown = errorCase(error);
  const found = thrown.code === 'ERR_APP' ? statusCase(500) : thrown;
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <ErrorShell>
          <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-5 text-center">
            <div role="alert" className="flex flex-col items-center gap-3">
              <span
                role="img"
                aria-label={`${found.display}: ${found.title}`}
                className="num dot-matrix -mb-3 select-none font-bold text-display tracking-tight"
              >
                {found.display}
              </span>
              <p className="max-w-sm text-fg-soft">{found.message}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={found.step === 'reload' ? () => window.location.reload() : reset}
                className="inline-flex h-9 items-center rounded-full bg-light px-4 font-semibold text-ink text-num transition duration-250 ease-ui hover:bg-white active:scale-95"
              >
                {found.step === 'reload' ? 'Reload' : 'Try again'}
              </button>
              {/* A full page load, not a route change: the router may be what failed. */}
              <button
                type="button"
                onClick={() => window.location.assign('/')}
                className="inline-flex h-9 items-center rounded-full bg-raised px-4 font-semibold text-fg text-num inset-ring inset-ring-line transition duration-250 ease-ui hover:text-white hover:inset-ring-line-hover"
              >
                Reload the terminal
              </button>
            </div>
          </main>
        </ErrorShell>
      </body>
    </html>
  );
}
