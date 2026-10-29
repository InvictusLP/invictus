import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RouteLoading } from '@/components/states/route-loading';
import { PortfolioView } from '@/features/portfolio';

export const metadata: Metadata = { title: 'Portfolio' };

export default function PortfolioPage() {
  return (
    // The view reads its tab and its period from the URL, which a prerendered page does not have.
    <Suspense fallback={<RouteLoading variant="dashboard" />}>
      <PortfolioView />
    </Suspense>
  );
}
