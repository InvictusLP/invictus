'use client';

import type { OpenPosition, PoolPathIdentity } from '@invictus/schemas';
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
import { PendingPositions, pendingText } from '@/features/positions/components/pending-positions';
import {
  PositionActions,
  PositionFees,
  PositionRange,
  PositionValue,
  type RowAction,
} from '@/features/positions/components/position-row.tsx';
import { usePositions } from '@/features/positions/hooks/use-positions';
import { useRefreshHoldings } from '@/features/positions/hooks/use-refresh-holdings';
import { claimSpec, closeSpec, rebalanceSpec, sendsAtOnce, stillListed } from '@/features/positions/model/actions.ts';
import { useLastTab } from '@/hooks';
import { useReturnFocus } from '@/hooks/use-return-focus';
import { routes } from '@/lib/routes';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { poolKeyOf } from '../model/listed';
import { type OrderMarket, PoolHistory } from './pool-history';
import { AddLiquidityDialog } from './trade-forms';

const ACTIVITY_TABS = ['positions', 'orders', 'history'] as const;
type Tab = (typeof ACTIVITY_TABS)[number];

const STATE_WORD = { 'in-range': 'In range', 'near-edge': 'Near edge', 'out-of-range': 'Out of range' } as const;
const STATE_TONE = { 'in-range': 'pos', 'near-edge': 'caution', 'out-of-range': 'neg' } as const;

/** The lists of this card: plain words in the quiet colour for the head, no capitals, rows that light faintly. */
const TH = 'sticky top-0 z-10 h-9 border-line-soft border-b bg-panel px-3 text-left font-normal text-fg-dim text-meta';
/** The lines of a value wrap where one would cut a figure: its change or rate, and its two token amounts. */
const TD = 'px-3 pt-4 pb-3 align-top [&>div>div]:h-auto [&>div>div]:flex-wrap [&>div>div]:gap-y-0';

const sameIdentity = (position: OpenPosition, identity: PoolPathIdentity) =>
  poolKeyOf(position.pool.identity) === poolKeyOf(identity);

function Positions({ identity, fullRange }: { identity: PoolPathIdentity; fullRange: boolean }) {
  const preferences = usePreferences();
  const refresh = useRefreshHoldings();
  const [review, setReview] = useState<ActionSpec | null>(null);
  const [adding, setAdding] = useState<OpenPosition | null>(null);
  useReturnFocus(review !== null || adding !== null);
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
  const query = usePositions(false, false);
  const listed = query.data?.positions ?? [];
  if (review && !stillListed(review, listed)) setReview(null);
  if (adding && !stillListed({ positionIds: [adding.id] }, listed)) setAdding(null);
  const auth = useAuth();
  if (auth.status === 'signed-out') return <SignInState context="positions" compact />;
  if (query.isPending)
    return (
      <div aria-busy="true">
        <span role="status" className="sr-only">
          Loading your positions
        </span>
        <PoolPositionsSkeleton fullRange={fullRange} />
      </div>
    );
  if (query.isError)
    return (
      <ErrorState title="Your positions could not be loaded" error={query.error} onRetry={() => void query.refetch()} />
    );
  const { pending } = query.data;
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
        {pending > 0 ? pendingText(pending) : 'No open positions'}
      </EmptyState>
    );
  return (
    <>
      <PendingPositions count={pending} className="border-line border-b px-3 py-2" />
      {/* Two lines to a position, so its actions and every figure fit the narrowest pane with no sideways scroll. No
          shape and no age here: the Positions page and a phone's position show them. */}
      <table className="w-full table-fixed border-collapse" aria-label="Your positions in this pool">
        <thead>
          <tr>
            <th scope="col" className={TH}>
              Range
            </th>
            <th scope="col" className={TH}>
              Value
            </th>
            <th scope="col" className={TH}>
              <span className="flex items-center justify-between gap-2">
                Fees
                <Button asChild variant="chip" size="sm">
                  <Link prefetch={false} href={routes.positions}>
                    Manage
                  </Link>
                </Button>
              </span>
            </th>
          </tr>
        </thead>
        {mine.map((position) => (
          <tbody
            key={position.id}
            className="border-line-soft border-b transition-colors duration-200 ease-ui last:border-b-0 hover:bg-fill-1"
          >
            <tr>
              <td colSpan={3} className="px-3 pt-3">
                <div className="flex items-center justify-between gap-2">
                  {/* A full range is always in range, and says so as the others do. */}
                  <StatusPill tone={STATE_TONE[position.state]}>{STATE_WORD[position.state]}</StatusPill>
                  <PositionActions position={position} onAction={(kind) => onAction(position, kind)} />
                </div>
              </td>
            </tr>
            <tr>
              <td className={TD}>
                <PositionRange position={position} />
              </td>
              <td className={TD}>
                <PositionValue position={position} />
              </td>
              <td className={TD}>
                <PositionFees position={position} />
              </td>
            </tr>
          </tbody>
        ))}
      </table>
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
      {adding ? <AddLiquidityDialog position={adding} onClose={() => setAdding(null)} onDone={refresh} /> : null}
    </>
  );
}

type ActivityPanelProps = {
  identity: PoolPathIdentity;
  market: OrderMarket;
  fullRange: boolean;
};

/**
 * The card under the chart (Positions, Orders and History, no Activities): the
 * user's positions in this pool, their limit orders, and their own history in it. What the user sends is told by its
 * toast and the inbox, and lands in the history.
 */
export function ActivityPanel({ identity, market, fullRange }: ActivityPanelProps) {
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
          <Positions identity={identity} fullRange={fullRange} />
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
