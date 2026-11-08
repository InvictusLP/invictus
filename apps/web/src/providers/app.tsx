import { NuqsAdapter } from 'nuqs/adapters/next/app';
import type { ReactNode } from 'react';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ConsentGate } from '@/features/shell/components/consent-gate';
import { AccountSettings } from './account-settings';
import { AuthProvider } from './auth';
import { PreferencesProvider } from './preferences';
import { QueryProvider } from './query';

/** The one component the root layout renders: every provider, in the order they depend on each other. */
export function AppProviders({ children, demoAvailable = false }: { children: ReactNode; demoAvailable?: boolean }) {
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
