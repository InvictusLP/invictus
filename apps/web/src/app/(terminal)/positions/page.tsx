import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RouteLoading } from '@/components/states/route-loading';
import { AddLiquidityDialog } from '@/features/pool/components/trade-forms';
import { PositionsView } from '@/features/positions';

export const metadata: Metadata = { title: 'Positions' };

export default function PositionsPage() {
  return (
    // The view reads its filter from the URL, which a prerendered page does not have.
    <Suspense fallback={<RouteLoading variant="positions" />}>
      <PositionsView AddDialog={AddLiquidityDialog} />
    </Suspense>
  );
}
