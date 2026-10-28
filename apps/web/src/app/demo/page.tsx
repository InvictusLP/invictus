import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { RouteLoading } from '@/components/states/route-loading';
import { demoAvailable } from '@/lib/env';

export const metadata: Metadata = { title: 'Demo', robots: { index: false } };

/** The auth provider enters the sample session and replaces this entry with Discover. */
export default function DemoPage() {
  if (!demoAvailable) notFound();
  return <RouteLoading />;
}
