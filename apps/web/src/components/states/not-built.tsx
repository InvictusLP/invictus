import Link from 'next/link';
import { statusCase } from '@/api';
import { Button } from '@/components/ui/button';
import { EnsureAppFrame } from '@/features/shell/components/ensure-app-frame.tsx';
import { routes } from '@/lib/routes';
import { StateScreen } from './state-screen';

/**
 * What a route shows until its screen exists: a real, explicit state, not a blank page and not a placeholder that
 * looks like loading. It names the screen and leads back to one that works.
 */
export function NotBuilt({ screen }: { screen: string }) {
  // A screen that is planned and not there yet is, in the words of the standard, not implemented.
  const found = statusCase(501);
  return (
    <EnsureAppFrame>
      <main className="flex flex-1 flex-col">
        <StateScreen
          code={found.display}
          title={screen}
          actions={
            <Button asChild variant="quiet" size="lg">
              <Link prefetch={false} href={routes.discover}>
                Back to Discover
              </Link>
            </Button>
          }
        >
          {found.message}
        </StateScreen>
      </main>
    </EnsureAppFrame>
  );
}
