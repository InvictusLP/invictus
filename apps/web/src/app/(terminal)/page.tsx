import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RouteLoading } from '@/components/states/route-loading';
import { DiscoverView } from '@/features/discover';

export const metadata: Metadata = { title: 'Discover' };

export default function DiscoverPage() {
  return (
    // The view reads the tab and the timeframe from the URL, which a prerendered page does not have.
    <Suspense fallback={<RouteLoading />}>
      <DiscoverView />
    </Suspense>
  );
}
