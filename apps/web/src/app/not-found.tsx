import type { Metadata } from 'next';
import { ErrorShell } from '@/components/states/error-shell';
import { NotFoundScreen } from '@/components/states/not-found-screen';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <ErrorShell reconnect={false}>
      <NotFoundScreen />
    </ErrorShell>
  );
}
