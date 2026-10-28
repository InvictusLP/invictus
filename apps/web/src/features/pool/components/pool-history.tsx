'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Check, Circle, LoaderCircle, X } from 'lucide-react';
import { useState } from 'react';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { SignInState } from '@/components/states/sign-in-state.tsx';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { Tooltip } from '@/components/ui/tooltip';
import { ActionDialog, type ActionSpec, phaseOf, useBusy, useOperationList, useSendSpec } from '@/features/actions';
import { FINAL_STATUSES, type Operation, type OperationKind, type OperationStep } from '@/internal/schemas/private';
import type { PoolDetail, PoolPathIdentity } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { formatAge, formatPrice, formatTokenAmount, formatUsd } from '@/lib/format';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { poolKeyOf } from '../model/listed';
import type { PoolLive } from '../model/live';
import { ExplorerLink, useExplorer } from './explorer-link';

const TH = 'sticky top-0 z-10 h-9 border-line-soft border-b bg-panel px-3 text-left font-normal text-fg-dim text-meta';
const TD = 'h-11 px-3';

const STEP_LABEL: Record<OperationStep, string> = {
  approve: 'Approve',
  wrap: 'Wrap',
  swap: 'Swap',
  mint: 'Deposit',
  withdraw: 'Withdraw',
  collect: 'Collect',
  order: 'Place order',
  fee: 'Fee',
};

/**
 * Each kind of operation as the Type column names and colours it, in the Invictus palette only (owner, 2026-10-23: no
 * purple or blue): liquidity put in in teal, taken out in the signal red, a limit order in the colour of its side, the
 * rest in plain text.
 */
const KIND: Record<OperationKind, { word: string; tone: string }> = {
  'create-position': { word: 'Deposit', tone: 'text-pos' },
  zap: { word: 'Zap', tone: 'text-pos' },
  add: { word: 'Add', tone: 'text-pos' },
  remove: { word: 'Remove', tone: 'text-accent-hi' },
  close: { word: 'Close', tone: 'text-accent-hi' },
  'claim-fees': { word: 'Claim fees', tone: 'text-fg' },
  rebalance: { word: 'Rebalance', tone: 'text-fg' },
  swap: { word: 'Swap', tone: 'text-fg' },
  'limit-order': { word: 'Limit order', tone: 'text-fg' },
  'cancel-order': { word: 'Cancel order', tone: 'text-fg' },
  'create-pool': { word: 'Create pool', tone: 'text-fg' },
  'claim-rewards': { word: 'Claim rewards', tone: 'text-fg' },
  send: { word: 'Send', tone: 'text-fg' },
  transfer: { word: 'Transfer', tone: 'text-fg' },
  distribute: { word: 'Distribute', tone: 'text-fg' },
  consolidate: { word: 'Consolidate', tone: 'text-fg' },
  bridge: { word: 'Bridge', tone: 'text-fg' },
  'export-key': { word: 'Export key', tone: 'text-fg' },
};

const typeOf = (operation: Operation) => {
  const side = operation.detail?.order?.side;
  if (operation.kind === 'limit-order' && side)
    return side === 'buy' ? { word: 'Limit buy', tone: 'text-bull' } : { word: 'Limit sell', tone: 'text-bear' };
  return KIND[operation.kind];
};

/** The tokens an operation moved, as "1.2 WETH + 300 SHA", or null when it says none. */
const amountsOf = (operation: Operation) =>
  operation.detail?.amounts.length
    ? operation.detail.amounts
        .map((item) => `${formatTokenAmount(item.amount) ?? item.amount} ${item.symbol}`)
        .join(' + ')
    : null;

/** What a limit order fills at: a price, or a market cap. */
const targetOf = (operation: Operation) => {
  const order = operation.detail?.order;
  if (!order) return null;
  return order.target === 'price'
    ? { label: 'Price', value: `$${formatPrice(order.atUsd) ?? order.atUsd}` }
    : { label: 'MC', value: formatUsd(order.atUsd) ?? `$${order.atUsd}` };
};

const STEP_ICON = { waiting: Circle, pending: LoaderCircle, done: Check, failed: X } as const;
const STEP_TONE = { waiting: 'text-fg-faint', pending: 'text-white', done: 'text-pos', failed: 'text-neg' } as const;

/** How an operation of one transaction reads as its one step, so every row has the same marks. */
const singleStep = (operation: Operation) =>
  ({
    label: 'Transaction',
    status:
      operation.error?.code === 'cancelled'
        ? 'done'
        : operation.status === 'failed' || operation.status === 'dropped'
          ? 'failed'
          : operation.status === 'submitted' || operation.status === 'pending'
            ? 'pending'
            : 'done',
  }) as const;

/**
 * The steps of an operation as a row of small marks: each transaction of one sent as several, or one "Transaction"
 * for one sent at once (Solana, or a single call), so a zap and a claim line up.
 */
function Steps({ operation }: { operation: Operation }) {
  const rows =
    operation.steps.length > 0
      ? operation.steps.map((row) => ({ label: STEP_LABEL[row.step], status: row.status }))
      : [singleStep(operation)];
  return (
    <ol className="flex items-center gap-2 text-meta">
      {rows.map((row) => {
        const Icon = STEP_ICON[row.status];
        return (
          <li key={row.label} title={row.label} className={cn('flex items-center gap-1', STEP_TONE[row.status])}>
            <Icon aria-hidden className={cn('size-3', row.status === 'pending' && 'animate-spin')} />
            {/* Marks alone, each named by its tooltip, so the row fits the card. */}
            <span className="sr-only">{row.label}</span>
            <span className="sr-only">, {row.status}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Status({ operation }: { operation: Operation }) {
  const phase = phaseOf(operation.status);
  // An order the user took off the book ended as they asked: said in plain words, not as a failure.
  if (operation.error?.code === 'cancelled')
    return (
      <Tooltip content={operation.error.message}>
        <StatusPill tone="neutral">Cancelled</StatusPill>
      </Tooltip>
    );
  const failed = phase === 'Failed' || phase === 'Dropped';
  const order = operation.kind === 'limit-order';
  // A limit order that is confirmed is placed and resting, open until it fills.
  const open = order && operation.status === 'confirmed';
  const pill = (
    <StatusPill
      tone={phase === 'Confirmed' && !open ? 'pos' : failed ? 'neg' : 'neutral'}
      live={!failed && phase !== 'Confirmed'}
    >
      {open ? 'Open' : operation.status === 'finalized' ? (order ? 'Filled' : 'Done') : phase}
    </StatusPill>
  );
  return failed && operation.error ? <Tooltip content={operation.error.message}>{pill}</Tooltip> : pill;
}

/** Where the base token trades now, in USD, for how far an order is from filling. */
export type OrderMarket = { priceUsd: number | null; marketCapUsd: number | null };

const numberOf = (value: { status: string; value?: string } | undefined) =>
  value && (value.status === 'ok' || value.status === 'stale') ? Number(value.value) : null;

/** The price now from the live state when it has one, else the detail's; the market cap moves with it. */
export const marketOf = (detail: PoolDetail, live: PoolLive | null): OrderMarket => {
  const listed = numberOf(detail.pool.priceUsd);
  const price = numberOf(live?.priceUsd) ?? listed;
  const cap = numberOf(detail.pool.marketCapUsd);
  return { priceUsd: price, marketCapUsd: cap !== null && price !== null && listed ? (cap * price) / listed : cap };
};

/**
 * Takes an open order off the book (owner, 2026-10-23): a `cancel-order` of it, previewed first when the user reviews
 * before sending. While it goes, the button says so; once it is included the order leaves Orders and reads Cancelled in
 * History.
 */
function CancelOrder({ operation, pool }: { operation: Operation; pool: string }) {
  const client = useQueryClient();
  const preferences = usePreferences();
  const sendSpec = useSendSpec();
  const busy = useBusy(operation.id, 'cancel-order');
  const [review, setReview] = useState<ActionSpec | null>(null);
  const type = typeOf(operation);
  const target = targetOf(operation);
  const amounts = amountsOf(operation);
  const spec: ActionSpec = {
    title: `Cancel ${type.word.toLowerCase()}`,
    fields: () => [],
    rows: () => [
      ...(amounts ? [{ label: 'Back to your wallet', value: amounts }] : []),
      ...(target ? [{ label: `Target ${target.label === 'MC' ? 'market cap' : 'price'}`, value: target.value }] : []),
      { label: 'Fills', value: 'Never: the order leaves the book' },
    ],
    commit: () => 'Cancel order',
    summary: () => `Cancel ${type.word.toLowerCase()}${target ? ` at ${target.value}` : ''}`,
    progress: () => `Cancelling the ${type.word.toLowerCase()}`,
    done: () => `${type.word} cancelled`,
    // The order's own row turns once its cancel is final: the lists are asked again at once.
    onConfirmed: () => void client.invalidateQueries({ predicate: (query) => query.queryKey[2] === 'operations' }),
    operation: () => ({
      kind: 'cancel-order',
      subjects: [operation.id, pool],
      chain: operation.chain,
      ...(operation.detail ? { detail: operation.detail } : {}),
    }),
  };
  const press = () => (preferences.confirmTransactions ? setReview(spec) : void sendSpec(spec));
  return (
    <>
      <Button variant="ghost" size="sm" onClick={press} disabled={busy !== null}>
        {busy ? (
          <>
            <LoaderCircle aria-hidden className="animate-spin" />
            Cancelling
          </>
        ) : (
          'Cancel'
        )}
      </Button>
      {review ? <ActionDialog spec={review} open onOpenChange={(open) => !open && setReview(null)} /> : null}
    </>
  );
}

function Dash() {
  return <span className="text-fg-faint">—</span>;
}

/**
 * The user's operations in this pool, as History (owner, 2026-10-22: beside Activities, zaps, position actions and
 * limit orders together) or as Orders (beside Positions: the limit orders still open, their history staying in
 * History). Each row: when it was sent, its time a link to its transaction, its kind in colour, the tokens it moved and
 * their worth, then the steps and how it ended, or for an order the price or market cap it fills at. Newest first, as
 * the API keeps them; the summary the user confirmed is the row's tooltip.
 */
export function PoolHistory({
  identity,
  orders = false,
  market,
}: {
  identity: PoolPathIdentity;
  orders?: boolean;
  /** For Orders: where the token trades now, for the Now and To target columns. */
  market?: OrderMarket;
}) {
  const auth = useAuth();
  const query = useOperationList({ pool: poolKeyOf(identity), ...(orders ? { kind: 'limit-order' as const } : {}) });
  const explorer = useExplorer(identity.chain);
  if (auth.status === 'signed-out') return <SignInState context={orders ? 'orders' : 'history'} compact />;
  if (query.isPending)
    return (
      <div aria-busy="true" className="flex flex-col gap-2 p-4">
        <span role="status" className="sr-only">
          {orders ? 'Loading your orders' : 'Loading your history'}
        </span>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  if (query.isError)
    return (
      <ErrorState
        title={orders ? 'Your orders could not be loaded' : 'Your history could not be loaded'}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  const { asOf } = query.data;
  const items = orders
    ? query.data.items.filter((operation) => !(FINAL_STATUSES as readonly string[]).includes(operation.status))
    : query.data.items;
  if (items.length === 0)
    return (
      <EmptyState>
        {orders
          ? 'No open limit order in this pool. Place one from the Limit tab.'
          : 'Nothing in this pool yet. A zap, a position action or a limit order shows up here.'}
      </EmptyState>
    );
  return (
    <table
      // Sized by what the cells hold, on one line each: the amounts and the steps are as long as they need.
      className="w-full border-collapse whitespace-nowrap"
      aria-label={orders ? 'Your orders in this pool' : 'Your history in this pool'}
    >
      <thead>
        <tr>
          <th scope="col" className={TH}>
            Time
          </th>
          <th scope="col" className={TH}>
            Type
          </th>
          <th scope="col" className={TH}>
            Amount
          </th>
          {orders ? (
            <>
              <th scope="col" className={cn(TH, 'text-right')}>
                Target
              </th>
              <th scope="col" className={cn(TH, 'text-right')}>
                Now
              </th>
              <th scope="col" className={cn(TH, 'text-right')}>
                To target
              </th>
            </>
          ) : (
            <>
              <th scope="col" className={cn(TH, 'text-right')}>
                Value
              </th>
              <th scope="col" className={TH}>
                Steps
              </th>
            </>
          )}
          <th scope="col" className={TH}>
            Status
          </th>
          {orders ? (
            <th scope="col" className={TH}>
              <span className="sr-only">Actions</span>
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {items.map((operation) => {
          const type = typeOf(operation);
          const amounts = amountsOf(operation);
          const target = targetOf(operation);
          const value = operation.detail?.valueUsd ? formatUsd(operation.detail.valueUsd) : null;
          const order = operation.detail?.order;
          const now = order ? (order.target === 'price' ? market?.priceUsd : market?.marketCapUsd) : null;
          const away = order && now ? ((Number(order.atUsd) - now) / now) * 100 : null;
          return (
            <tr
              key={operation.id}
              className="transition-colors duration-200 ease-ui hover:bg-fill-1"
              title={operation.summary}
            >
              <td className={cn(TD, 'num text-fg-soft')}>
                <ExplorerLink
                  href={operation.txHash ? explorer?.tx(operation.txHash) : undefined}
                  what="the transaction"
                  tip="View tx"
                >
                  {formatAge(Math.max(asOf - operation.submittedAt, 0))}
                </ExplorerLink>
              </td>
              <td className={cn(TD, type.tone)}>{type.word}</td>
              <td className={cn(TD, 'num text-fg')}>{amounts ?? <Dash />}</td>
              {orders ? (
                <>
                  <td className={cn(TD, 'num text-right text-white')}>
                    {target ? (
                      <>
                        <span className="text-fg-dim">{target.label} </span>
                        {target.value}
                      </>
                    ) : (
                      <Dash />
                    )}
                  </td>
                  <td className={cn(TD, 'num text-right text-fg-soft')}>
                    {now ? (
                      order?.target === 'price' ? (
                        `$${formatPrice(String(now)) ?? now}`
                      ) : (
                        formatUsd(now.toFixed(2))
                      )
                    ) : (
                      <Dash />
                    )}
                  </td>
                  <td
                    className={cn(
                      TD,
                      'num text-right',
                      away === null ? 'text-fg-faint' : away < 0 ? 'text-bear' : 'text-bull',
                    )}
                  >
                    {away === null ? '—' : `${away > 0 ? '+' : ''}${away.toFixed(1)}%`}
                  </td>
                </>
              ) : (
                <>
                  <td className={cn(TD, 'num text-right text-white')}>{value ?? <Dash />}</td>
                  <td className={TD}>
                    <Steps operation={operation} />
                  </td>
                </>
              )}
              <td className={TD}>
                <Status operation={operation} />
              </td>
              {orders ? (
                <td className={cn(TD, 'text-right')}>
                  {operation.status === 'confirmed' ? (
                    <CancelOrder operation={operation} pool={poolKeyOf(identity)} />
                  ) : null}
                </td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
