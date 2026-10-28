import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';

export const metadata: Metadata = { title: 'Welcome' };

export default function WelcomePage() {
  return <NotBuilt screen="First run" />;
}
