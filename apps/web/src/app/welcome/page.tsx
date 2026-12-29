import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';
import { AppProviders } from '@/providers/app';

export const metadata: Metadata = { title: 'Welcome' };

export default function WelcomePage() {
  return (
    <AppProviders>
      <NotBuilt screen="First run" />
    </AppProviders>
  );
}
