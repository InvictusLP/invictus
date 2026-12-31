'use client';

import type { PoolDetail, PositionList, poolPathSchema } from '@invictus/schemas';
import { ArrowDownUp, Clock, Plus } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import type { z } from 'zod';
import type { LiveStatus } from '@/api';
import { chainOf } from '@/components/identity/registry';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { PoolPositionsSkeleton } from '@/components/states/positions-skeleton.tsx';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { BottomSheet } from '@/components/ui/bottom-sheet.tsx';
import { Button } from '@/components/ui/button';
import { TabsContent } from '@/components/ui/tabs';
import { ActionContent, type ActionSpec, useSendSpec } from '@/features/actions/components/action-dialog';
import { PendingPositions, pendingText } from '@/features/positions/components/pending-positions';
import { usePositions } from '@/features/positions/hooks/use-positions';
import { useRefreshHoldings } from '@/features/positions/hooks/use-refresh-holdings';
import { sendsAtOnce, stillListed } from '@/features/positions/model/actions.ts';
import { useLastTab } from '@/hooks';
import { useReturnFocus } from '@/hooks/use-return-focus';
import { cn } from '@/lib/cn';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { poolKeyOf } from '../model/listed.ts';
import type { PoolLive } from '../model/live.ts';
import { MobilePosition, MobilePositionDetail } from './mobile-position.tsx';
import { MOBILE_TABS, MobileWorkstationPanels } from './mobile-workstation-panels.tsx';
import { marketOf, PoolHistory } from './pool-history.tsx';
import { PoolHeader, PoolSection } from './pool-panel.tsx';
import type { SwapDraft } from './swap-panel';
import { AddLiquidityDialog, LimitPanel, loadDeposit, loadLimit, loadSwap, SwapPanel, TradePanel } from './trade-forms';
import type { RangeDraft, TradeDraft } from './trade-panel';

type OpenPosition = PositionList['positions'][number];
type PoolPathIdentity = z.infer<typeof poolPathSchema>;
type Props = {
  identity: PoolPathIdentity;
  detail: PoolDetail;
  chart: ReactNode;
  status: LiveStatus;
  onReconnect: () => void;
  live: PoolLive | null;
  zapAmount: number | null;
  range: RangeDraft;
  onRange: (range: RangeDraft) => void;
};
type Sheet = 'create' | 'swap' | 'limit' | 'manage';

/** A half of the Swap and Limit pill: its icon and word, the pill's own surface, lighter when pressed or pointed at. */
const SEGMENT =
  'flex h-full items-center gap-1.5 rounded-full px-3.5 font-semibold text-fg text-num transition duration-200 ease-ui hover:text-white active:scale-95 [&_svg]:size-4 [&_svg]:shrink-0';

export function MobileWorkstation({
  identity,
  detail,
  chart,
  status,
  onReconnect,
  live,
  zapAmount,
  range,
  onRange,
}: Props) {
  const auth = useAuth();
  const preferences = usePreferences();
  const query = usePositions(false, false);
  const [tab, setTab] = useLastTab('pool-mobile', MOBILE_TABS, 'positions');
  const [sheet, setSheet] = useState<Sheet>('create');
  const [sheetOpen, setSheetOpen] = useState(Boolean(zapAmount));
  const sendSpec = useSendSpec();
  const [selected, setSelected] = useState<string | null>(null);
  const [review, setReview] = useState<ActionSpec | null>(null);
  const [adding, setAdding] = useState<OpenPosition | null>(null);
  const listed = query.data?.positions ?? [];
  if (review && !stillListed(review, listed)) setReview(null);
  if (adding && !stillListed({ positionIds: [adding.id] }, listed)) setAdding(null);
  if (sheet === 'manage' && !query.data && sheetOpen) setSheetOpen(false);
  useReturnFocus(review !== null || adding !== null);
  const refreshHoldings = useRefreshHoldings();
  const [tradeDraft, setTradeDraft] = useState<TradeDraft>();
  const [swapDraft, setSwapDraft] = useState<SwapDraft>();
  const loginAfterClose = useRef(false);
  const mine = (query.data?.positions ?? []).filter(
    (position) => poolKeyOf(position.pool.identity) === poolKeyOf(identity),
  );
  const position = mine.find((item) => item.id === selected);
  const open = (next: Sheet) => {
    setReview(null);
    setSheet(next);
    setSheetOpen(true);
  };
  const dismiss = () => {
    setSheetOpen(false);
  };
  const signIn = () => {
    loginAfterClose.current = true;
    dismiss();
  };
  const title =
    review?.title ??
    (sheet === 'create'
      ? 'Create position'
      : sheet === 'swap'
        ? 'Swap'
        : sheet === 'limit'
          ? 'Limit order'
          : 'Manage position');

  return (
    <main data-mobile-workstation className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">
        {detail.pool.base.symbol} / {detail.pool.quote.symbol}
      </h1>
      <PoolHeader detail={detail} status={status} onReconnect={onReconnect} />
      <MobileWorkstationPanels
        chart={chart}
        tab={tab}
        onTabChange={(next) => setTab(next as (typeof MOBILE_TABS)[number])}
      >
        <TabsContent value="positions" className="flex min-h-60 flex-col">
          <div className="flex flex-1 flex-col p-3">
            {auth.status === 'signed-out' ? (
              <SignInState context="positions" compact />
            ) : query.isPending ? (
              <div aria-busy="true">
                <span role="status" className="sr-only">
                  Loading your positions
                </span>
                <PoolPositionsSkeleton mobile fullRange={detail.pool.spacing === null} />
              </div>
            ) : query.isError ? (
              <ErrorState
                title="Your positions could not be loaded"
                error={query.error}
                onRetry={() => void query.refetch()}
              />
            ) : mine.length ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <PendingPositions count={query.data.pending} className="md:col-span-2" />
                {mine.map((item) => (
                  <MobilePosition
                    key={item.id}
                    position={item}
                    asOf={query.data?.asOf ?? detail.asOf}
                    onManage={() => {
                      setSelected(item.id);
                      open('manage');
                    }}
                  />
                ))}
              </div>
            ) : (
              <EmptyState>{query.data.pending > 0 ? pendingText(query.data.pending) : 'No open positions'}</EmptyState>
            )}
          </div>
        </TabsContent>
        <TabsContent value="orders" className="flex min-h-60 flex-col overflow-x-auto">
          <PoolHistory identity={identity} orders market={marketOf(detail, live)} />
        </TabsContent>
        <TabsContent value="history" className="flex min-h-60 flex-col overflow-x-auto">
          <PoolHistory identity={identity} />
        </TabsContent>
        {(['overview', 'token', 'metrics'] as const).map((section) => (
          <TabsContent key={section} value={section}>
            <PoolSection identity={identity} detail={detail} live={live} status={status} section={section} />
          </TabsContent>
        ))}
      </MobileWorkstationPanels>
      <section
        aria-label="Pool actions"
        className="mobile-workstation-actions flex shrink-0 gap-2 border-line border-t bg-panel px-3 py-2"
      >
        {/* Swap and Limit are one pill of two halves, the quieter way to trade beside the one red action. */}
        <div className="flex h-12 shrink-0 items-center rounded-full bg-raised inset-ring inset-ring-line">
          <button
            type="button"
            aria-label="Swap"
            className={SEGMENT}
            onClick={() => open('swap')}
            onFocus={loadSwap}
            onPointerEnter={loadSwap}
          >
            <ArrowDownUp aria-hidden />
            <span data-mobile-action-label>Swap</span>
          </button>
          <span aria-hidden className="h-5 w-px shrink-0 bg-line" />
          <button
            type="button"
            aria-label="Limit order"
            className={SEGMENT}
            onClick={() => open('limit')}
            onFocus={loadLimit}
            onPointerEnter={loadLimit}
          >
            <Clock aria-hidden />
            <span data-mobile-action-label>Limit</span>
          </button>
        </div>
        {/* One word on a phone, so the button keeps its room beside the Swap and Limit pill. */}
        <Button
          aria-label="Create position"
          variant="commit"
          size="touchFull"
          className="flex-1"
          onClick={() => open('create')}
          onFocus={loadDeposit}
          onPointerEnter={loadDeposit}
        >
          <Plus aria-hidden />
          Create
        </Button>
      </section>
      <BottomSheet
        open={sheetOpen}
        onOpenChange={(value) => {
          if (!value) dismiss();
        }}
        title={title}
        description={`${detail.pool.base.symbol} / ${detail.pool.quote.symbol} · ${chainOf(identity.chain)?.name ?? identity.chain}`}
        onClosed={() => {
          if (loginAfterClose.current) {
            loginAfterClose.current = false;
            if (auth.status === 'signed-out') requestAnimationFrame(auth.signIn);
          }
        }}
      >
        <div hidden={Boolean(review)} className={cn('min-h-0 flex-1 flex-col', review ? 'hidden' : 'flex')}>
          {sheet === 'create' ? (
            <TradePanel
              identity={identity}
              detail={detail}
              liquidityRevision={live?.liquidityRevision ?? null}
              zapAmount={zapAmount}
              range={range}
              onRange={onRange}
              {...(tradeDraft ? { draft: tradeDraft } : {})}
              onDraftChange={setTradeDraft}
              onReview={setReview}
              onSignIn={signIn}
            />
          ) : null}
          {sheet === 'swap' ? (
            <SwapPanel
              identity={identity}
              detail={detail}
              {...(swapDraft ? { draft: swapDraft } : {})}
              onDraftChange={setSwapDraft}
              onReview={setReview}
              onSignIn={signIn}
            />
          ) : null}
          {sheet === 'limit' ? (
            <LimitPanel identity={identity} detail={detail} onReview={setReview} onSignIn={signIn} />
          ) : null}
          {sheet === 'manage' && position ? (
            <MobilePositionDetail
              position={position}
              onAdd={() => setAdding(position)}
              asOf={query.data?.asOf ?? detail.asOf}
              onReview={(spec) => {
                if (sendsAtOnce(spec, preferences.confirmTransactions)) void sendSpec(spec);
                else setReview(spec);
              }}
            />
          ) : sheet === 'manage' && query.data ? (
            <EmptyState>{query.data.pending > 0 ? pendingText(query.data.pending) : 'Position closed'}</EmptyState>
          ) : null}
        </div>
        {review ? (
          <ActionContent key={review.title} spec={review} onClose={dismiss} onBack={() => setReview(null)} />
        ) : null}
      </BottomSheet>
      {adding ? (
        <AddLiquidityDialog position={adding} onClose={() => setAdding(null)} onDone={refreshHoldings} />
      ) : null}
    </main>
  );
}
