'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { errorCase } from '@/api';
import { Button } from '@/components/ui/button';
import { EnsureAppFrame } from '@/features/shell/components/ensure-app-frame.tsx';
import { routes } from '@/lib/routes';
import { StateScreen } from './state-screen';

/**
 * What a route shows when it fails. It replaces only the failed route, so the frame around it stays usable. The
 * failure is shown as its standard case (`api/error-cases`): its code, what it means and the step that helps. It
 * never shows why in the words of the code: an error's message can hold an address or a detail of the server. The
 * diagnostic details remain in the console, not in the screen.
 */
export function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const found = errorCase(error);
  useEffect(() => {
    // Diagnostic details remain available without adding a readout to the screen.
    console.error(error);
  }, [error]);

  return (
    <EnsureAppFrame>
      <main className="flex flex-1 flex-col">
        <StateScreen
          alert={found.tone === 'neg'}
          code={found.display}
          title="This page could not be loaded"
          actions={
            found.step === 'none' ? (
              <Button asChild size="lg">
                <Link prefetch={false} href={routes.discover}>
                  Back to Discover
                </Link>
              </Button>
            ) : (
              <Button size="lg" onClick={found.step === 'reload' ? () => window.location.reload() : reset}>
                {found.step === 'reload' ? 'Reload' : 'Try again'}
              </Button>
            )
          }
        >
          {found.title}
        </StateScreen>
      </main>
    </EnsureAppFrame>
  );
}
