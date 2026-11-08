import type { Metadata } from 'next';
import page from '@/content/legal/privacy.json';
import { LegalPage } from '@/features/legal/legal-page';

export const metadata: Metadata = { title: page.title };

export default function Page() {
  return <LegalPage page={page} />;
}
