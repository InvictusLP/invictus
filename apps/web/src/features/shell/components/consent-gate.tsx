'use client';

import { accountSchema } from '@invictus/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ApiError, get, post, queryKeys } from '@/api';
import { ErrorState } from '@/components/states/error-state';
import { StateScreen } from '@/components/states/state-screen';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { notices } from '@/components/ui/toast';
import { legalRoutes } from '@/lib/routes';
import { useAccountId, useAuth } from '@/providers/auth';
import { FirstRun } from './first-run';

const Receive = dynamic(() => import('@/features/portfolio/components/receive').then((m) => m.Receive));
const NAMES = { terms: 'Terms of use', risk: 'Risk disclosure' } as const;

/** Only against the real API: the mock's sample account has no consents to accept. */
const REAL = process.env.NEXT_PUBLIC_MOCK_MODE === 'false';

/**
 * Holds the app back until the signed-in account has accepted every text the API still requires (`requiredConsents` of
 * `GET /v1/me`). It fails closed: while the account is being read, or cannot be, the app is not shown. Each text is
 * accepted by its version (`POST /v1/me/consents`); the answer is the account, which decides whether the gate opens.
 * An account with no wallet then makes one and sees its address to fund it (`FirstRun`).
 */
export function ConsentGate({ children }: { children: ReactNode }) {
  const account = useAccountId();
  const pathname = usePathname();
  const auth = useAuth();
  const client = useQueryClient();
  // The wallet just made, whose address is shown to fund it once the app opens.
  const [funding, setFunding] = useState<string | null>(null);
  const key = queryKeys.me(account ?? '');
  const me = useQuery({
    enabled: REAL && account !== null,
    queryKey: key,
    queryFn: ({ signal }) => get('/v1/me', accountSchema, { signal }),
    staleTime: 60_000,
  });
  const accept = useMutation({
    mutationFn: (text: { kind: 'terms' | 'risk'; version: string }) =>
      // Only the kind and the version: the API refuses a body with another field, such as the text's address.
      post('/v1/me/consents', { kind: text.kind, version: text.version }, accountSchema, {
        idempotencyKey: `consent-${text.kind}-${text.version}`,
      }),
    onSuccess: (updated) => client.setQueryData(key, updated),
    onError: (cause) =>
      notices.actionFailed(
        'That was not recorded',
        cause instanceof ApiError ? (cause.reason ?? cause.message) : 'Try again.',
      ),
  });
  // The legal texts stay readable: the gate sends an account to them before it can accept.
  const legal = legalRoutes.some((route) => pathname === route || pathname === `${route}/`);
  if (!REAL || account === null || legal) return children;
  if (me.isError)
    return <ErrorState title="Your account could not be loaded" error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data)
    return (
      <div className="flex flex-1 items-center justify-center">
        <LoadingSpinner label="Loading your account" />
      </div>
    );
  const required = me.data.requiredConsents;
  if (required.length === 0) {
    if (me.data.wallets.length === 0)
      return (
        <FirstRun
          onMade={async (id) => {
            await me.refetch();
            setFunding(id);
          }}
        />
      );
    const made = me.data.wallets.find((wallet) => wallet.id === funding);
    return (
      <>
        {children}
        {made ? <Receive wallet={made} open onOpenChange={(open) => !open && setFunding(null)} /> : null}
      </>
    );
  }
  return (
    <StateScreen
      code="Sign"
      title="Accept to continue"
      actions={
        <>
          {required.map((text) => (
            <span key={`${text.kind}:${text.version}`} className="flex items-center gap-3">
              <a href={text.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                {NAMES[text.kind]}
              </a>
              <Button size="lg" disabled={accept.isPending} onClick={() => accept.mutate(text)}>
                I accept
              </Button>
            </span>
          ))}
          {auth.status === 'signed-in' ? (
            <Button variant="quiet" size="lg" onClick={() => void auth.signOut()}>
              Sign out
            </Button>
          ) : null}
        </>
      }
    >
      Read each text, then accept it to open INVICTUS. Nothing is shown until you have.
    </StateScreen>
  );
}
