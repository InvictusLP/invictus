'use client';

import type { OpenPosition, PoolPathIdentity } from '@invictus/contracts';
import Link from 'next/link';
import { useState } from 'react';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { PoolPositionsSkeleton } from '@/components/states/positions-skeleton.tsx';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { Button } from '@/components/ui/button';
import { StatusPill } from '@/components/ui/status-pill';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ActionDialog, type ActionSpec, useSendSpec } from '@/features/actions/components/action-dialog';
import {
  PositionActions,
  PositionFees,
  PositionRange,
  PositionValue,
  type RowAction,
} from '@/features/positions/components/position-row.tsx';
import { usePositions } from '@/features/positions/hooks/use-positions';
import { useRefreshHoldings } from '@/features/positions/hooks/use-refresh-holdings';
import { claimSpec, closeSpec, rebalanceSpec, sendsAtOnce } from '@/features/positions/model/actions.ts';
import { useLastTab } from '@/hooks';
import { cn } from '@/lib/cn';
import { routes } from '@/lib/routes';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { poolKeyOf } from '../model/listed';
import { AddLiquidityDialog } from './add-liquidity.tsx';
import { type OrderMarket, PoolHistory } from './pool-history';

const ACTIVITY_TABS = ['positions', 'orders', 'history'] as const;
type Tab = (typeof ACTIVITY_TABS)[number];

const STATE_WORD = { 'in-range': 'In range', 'near-edge': 'Near edge', 'out-of-range': 'Out of range' } as const;
const STATE_TONE = { 'in-range': 'pos', 'near-edge': 'caution', 'out-of-range': 'neg' } as const;

/** The lists of this card: plain words in the quiet colour for the head, no capitals, rows that light faintly. */
const TABLE = 'w-full table-fixed border-collapse';
const TH = 'sticky top-0 z-10 h-9 border-line-soft border-b bg-panel px-4 text-left font-normal text-fg-dim text-meta';
const TR = 'transition-colors duration-200 ease-ui hover:bg-fill-1';
const TD = 'h-11 px-4';

const sameIdentity = (position: OpenPosition, identity: PoolPathIdentity) =>
  poolKeyOf(position.pool.identity) === poolKeyOf(identity);

function Positions({ identity }: { identity: PoolPathIdentity }) {
  const preferences = usePreferences();
  const refresh = useRefreshHoldings();
  const { live } = preferences;
  const [review, setReview] = useState<ActionSpec | null>(null);
  const [adding, setAdding] = useState<OpenPosition | null>(null);
  const send = useSendSpec();
  const onAction = (position: OpenPosition, kind: RowAction) => {
    // An add is quoted by the pool first, in its own dialog.
    if (kind === 'add') return setAdding(position);
    const spec =
      kind === 'claim'
        ? claimSpec([position], preferences, refresh)
        : kind === 'close'
          ? closeSpec([position], preferences, refresh)
          : rebalanceSpec([position], preferences, refresh);
    if (sendsAtOnce(spec, preferences.confirmTransactions)) void send(spec);
    else setReview(spec);
  };
  const query = usePositions(live);
  const auth = useAuth();
  if (auth.status === 'signed-out') return <SignInState context="positions" compact />;
  if (query.isPending)
    return (
      <div aria-busy="true">
        <span role="status" className="sr-only">
          Loading your positions
        </span>
        <PoolPositionsSkeleton />
      </div>
    );
  if (query.isError)
    return (
      <ErrorState title="Your positions could not be loaded" error={query.error} onRetry={() => void query.refetch()} />
    );
  const mine = query.data.positions.filter((position) => sameIdentity(position, identity));
  if (mine.length === 0)
    return (
      <EmptyState
        action={
          <Button asChild variant="chip" size="md">
            <Link prefetch={false} href={routes.positions}>
              All positions
            </Link>
          </Button>
        }
      >
        No open position in this pool. One you add here shows up in this tab.
      </EmptyState>
    );
  return (
    <>
      {/* No shape and no age here: in a panel this narrow they pushed the status, the value and the
          fees out of place. The Positions page and a phone's position still show them. */}
      <table className={cn(TABLE, 'min-w-220')} aria-label="Your positions in this pool">
        <thead>
          <tr>
            <th scope="col" className={cn(TH, 'w-36')}>
              Status
            </th>
            <th scope="col" className={cn(TH, 'w-52')}>
              Range
            </th>
            <th scope="col" className={cn(TH, 'w-40')}>
              Value
            </th>
            <th scope="col" className={cn(TH, 'w-40')}>
              Fees
            </th>
            <th scope="col" className={cn(TH, 'w-52 text-right')}>
              <Button asChild variant="chip" size="sm">
                <Link prefetch={false} href={routes.positions}>
                  Manage
                </Link>
              </Button>
            </th>
          </tr>
        </thead>
        <tbody>
          {mine.map((position) => (
            <tr key={position.id} className={TR}>
              <td className={TD}>
                {/* A full range is always in range, and says so as the others do. */}
                <StatusPill tone={STATE_TONE[position.state]}>{STATE_WORD[position.state]}</StatusPill>
              </td>
              <td className={cn(TD, 'py-4')}>
                <PositionRange position={position} />
              </td>
              <td className={cn(TD, 'py-4')}>
                <PositionValue position={position} />
              </td>
              <td className={cn(TD, 'py-4')}>
                <PositionFees position={position} />
              </td>
              <td className={TD}>
                <PositionActions position={position} onAction={(kind) => onAction(position, kind)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
      {adding ? <AddLiquidityDialog position={adding} onClose={() => setAdding(null)} onDone={refresh} /> : null}
    </>
  );
}

type ActivityPanelProps = {
  identity: PoolPathIdentity;
  market: OrderMarket;
};

/**
 * The card under the chart (Positions, Orders and History, no Activities): the
 * user's positions in this pool, their limit orders, and their own history in it. What the user sends is told by its
 * toast and the inbox, and lands in the history.
 */
export function ActivityPanel({ identity, market }: ActivityPanelProps) {
  const [tab, setTab] = useLastTab<Tab>('pool-activity', ACTIVITY_TABS, 'positions');
  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center border-line border-b px-4">
        <TabsList aria-label="Activity">
          <TabsTrigger value="positions">Positions</TabsTrigger>
          <TabsTrigger value="orders">Orders</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        <TabsContent value="positions" className="flex flex-1 flex-col">
          <Positions identity={identity} />
        </TabsContent>
        <TabsContent value="orders" className="flex flex-1 flex-col">
          <PoolHistory identity={identity} orders market={market} />
        </TabsContent>
        <TabsContent value="history" className="flex flex-1 flex-col">
          <PoolHistory identity={identity} />
        </TabsContent>
      </div>
    </Tabs>
  );
}
