import { NuqsAdapter } from 'nuqs/adapters/next/app';
import type { ReactNode } from 'react';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConsentGate } from '@/features/shell/components/consent-gate';
import { demoAvailable } from '@/lib/env';
import { AccountSettings } from './account-settings';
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
              <AccountSettings />
              <ConsentGate>{children}</ConsentGate>
              <Toaster />
            </AuthProvider>
          </TooltipProvider>
        </PreferencesProvider>
      </QueryProvider>
    </NuqsAdapter>
  );
}
