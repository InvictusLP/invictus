import { NuqsAdapter } from 'nuqs/adapters/next/app';
import type { ReactNode } from 'react';
import { ToastHost } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { demoAvailable } from '@/lib/env';
import { AccountGate } from './account-gate';
import { AuthProvider } from './auth';
import { PreferencesProvider } from './preferences';
import { QueryProvider } from './query';

/** Interactive screens share the terminal providers. Static documents never need a session. */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NuqsAdapter>
      <QueryProvider>
        <PreferencesProvider>
          <TooltipProvider>
            <AuthProvider demoAvailable={demoAvailable}>
              <AccountGate>{children}</AccountGate>
              <ToastHost />
            </AuthProvider>
          </TooltipProvider>
        </PreferencesProvider>
      </QueryProvider>
    </NuqsAdapter>
  );
}
