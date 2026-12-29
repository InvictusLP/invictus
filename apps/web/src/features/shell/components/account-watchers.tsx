'use client';

import dynamic from 'next/dynamic';
import { useAccountId } from '@/providers/auth';

const OperationWatcher = dynamic(() => import('@/features/actions').then((m) => m.OperationWatcher));
const RangeAlerts = dynamic(() => import('@/features/positions/components/range-alerts').then((m) => m.RangeAlerts));

export function AccountWatchers() {
  const account = useAccountId();
  return account ? (
    <>
      <RangeAlerts key={account} />
      <OperationWatcher />
    </>
  ) : null;
}
