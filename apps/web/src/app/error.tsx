'use client';

import { useEffect } from 'react';
import { errorCase, statusCase } from '@/api/error-cases';
import { ErrorShell } from '@/components/states/error-shell.tsx';

export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // The failure as its standard case. A failure of the whole app with no other cause is a 500.
  const thrown = errorCase(error);
  const found = thrown.code === 'ERR_APP' ? statusCase(500) : thrown;
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <ErrorShell>
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-5 text-center">
        <div role="alert" className="flex flex-col items-center gap-3">
          <span
            role="img"
            aria-label={`${found.display}: The terminal could not be loaded`}
            className="num dot-matrix -mb-3 select-none font-bold text-display tracking-tight"
          >
            {found.display}
          </span>
          <p className="max-w-sm text-fg-soft">{found.title}</p>
        </div>
        {/* The links of the shell above load a whole page, for when the router is what failed. */}
        <button
          type="button"
          onClick={found.step === 'reload' ? () => window.location.reload() : reset}
          className="inline-flex h-9 items-center rounded-full bg-light px-4 font-semibold text-ink text-num transition duration-250 ease-ui hover:bg-white active:scale-95"
        >
          {found.step === 'reload' ? 'Reload' : 'Try again'}
        </button>
      </main>
    </ErrorShell>
  );
}
