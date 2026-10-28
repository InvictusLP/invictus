import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RouteLoading } from '@/components/states/route-loading';
import { RewardsView } from '@/features/rewards';

export const metadata: Metadata = { title: 'Rewards' };

export default function RewardsPage() {
  return (
    // The view reads its tab from the URL, which a prerendered page does not have.
    <Suspense fallback={<RouteLoading variant="rewards" />}>
      <RewardsView />
    </Suspense>
  );
}
