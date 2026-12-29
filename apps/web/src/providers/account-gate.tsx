'use client';

import { lazy, type ReactNode, Suspense } from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { useAccountId } from './auth';

const AccountSettings = lazy(() => import('./account-settings').then((m) => ({ default: m.AccountSettings })));
const ConsentGate = lazy(() =>
  import('@/features/shell/components/consent-gate').then((m) => ({ default: m.ConsentGate })),
);

/** Never render a signed-in screen before its required consents have been checked. */
export function AccountGate({ children }: { children: ReactNode }) {
  const account = useAccountId();
  if (account === null) return children;
  return (
    <Suspense fallback={<LoadingSpinner label="Loading your account" />}>
      <AccountSettings />
      <ConsentGate key={account}>{children}</ConsentGate>
    </Suspense>
  );
}
