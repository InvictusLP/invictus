import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';

export const metadata: Metadata = { title: 'Share' };

export default function SharePage() {
  return <NotBuilt screen="Share studio" />;
}
