import type { Metadata } from 'next';
import { AlertRules } from '@/features/alerts';

export const metadata: Metadata = { title: 'Alerts' };

export default function AlertsPage() {
  return <AlertRules />;
}
