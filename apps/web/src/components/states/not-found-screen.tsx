'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { statusCase } from '@/api';
import { Button } from '@/components/ui/button';
import { EnsureAppFrame } from '@/features/shell/components/ensure-app-frame.tsx';
import { routes } from '@/lib/routes';
import { StateScreen } from './state-screen';

/** An address that matches no page: its code, description and next steps. */
export function NotFoundScreen() {
  const router = useRouter();
  const found = statusCase(404);
  return (
    <EnsureAppFrame>
      <main className="flex flex-1 flex-col">
        <StateScreen
          code={found.display}
          title={found.title}
          actions={
            <>
              <Button asChild size="lg">
                <Link prefetch={false} href={routes.discover}>
                  Back to Discover
                </Link>
              </Button>
              <Button variant="quiet" size="lg" onClick={() => router.back()}>
                Go back
              </Button>
            </>
          }
        >
          {found.message}
        </StateScreen>
      </main>
    </EnsureAppFrame>
  );
}
