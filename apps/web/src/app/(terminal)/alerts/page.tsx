import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';

export const metadata: Metadata = { title: 'Alerts' };

export default function AlertsPage() {
  return <NotBuilt screen="Alerts" />;
}
