import type { Metadata } from 'next';
import { SettingsPage } from '@/features/shell';

export const metadata: Metadata = { title: 'Settings' };

export default function Settings() {
  return <SettingsPage />;
}
