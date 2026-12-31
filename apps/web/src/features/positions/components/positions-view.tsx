'use client';

import type { OpenPosition } from '@invictus/schemas';
import { RANGE_STATES } from '@invictus/schemas';
import { ArrowDownToLine, Eye, EyeOff, LoaderCircle, LogOut, RefreshCw } from 'lucide-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { type ComponentType, useMemo, useState } from 'react';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { ActionDialog, type ActionSpec, useSendSpec } from '@/features/actions/components/action-dialog';
import { useBusyAny } from '@/features/actions/hooks/use-operations';
import { FindPool, ViewState } from '@/features/portfolio/components/view-state';
import { PageBody, SubBar } from '@/features/shell/components/frame';
import { useChainScope } from '@/features/shell/hooks/use-chain-scope';
import { useRememberTab } from '@/hooks';
import { cn } from '@/lib/cn';
import { routes } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePositions } from '../hooks/use-positions';
import { useRefreshHoldings } from '../hooks/use-refresh-holdings';
import { claimSpec, closeSpec, rebalanceSpec, sendsAtOnce, stillListed } from '../model/actions';
import { hasFees, isFullRange } from '../model/read';
import { PendingPositions, pendingText } from './pending-positions';
import { COLUMNS, PositionRow, type RowAction } from './position-row';

const FILTERS = ['all', ...RANGE_STATES] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABEL: Record<Filter, string> = {
  all: 'All',
  'in-range': 'In range',
  'near-edge': 'Near edge',
  'out-of-range': 'Out of range',
};

const NO_POSITIONS: OpenPosition[] = [];

/** The dialog that adds to a position, given by the page: it is quoted by the pool, which this feature does not read. */
export type AddDialog = ComponentType<{ position: OpenPosition; onClose: () => void; onDone: () => void }>;

function List({ query, AddDialog }: { query: ReturnType<typeof usePositions>; AddDialog?: AddDialog }) {
  const rows = query.data?.positions ?? NO_POSITIONS;
  const preferences = usePreferences();
  const [filter, setFilter] = useQueryState('state', parseAsStringLiteral(FILTERS).withDefault('all'));
  useRememberTab(routes.positions, filter);
  const [action, setAction] = useState<ActionSpec | null>(null);
  const [adding, setAdding] = useState<OpenPosition | null>(null);
  if (action && !stillListed(action, rows)) setAction(null);
  if (adding && !stillListed({ positionIds: [adding.id] }, rows)) setAdding(null);
  const sendSpec = useSendSpec();

  const scope = useChainScope();
  // Only the chains the top bar's selector chose, as on Discover.
  const positions = useMemo(
    () => rows.filter((position) => scope.slugs.has(position.pool.identity.chain)),
    [rows, scope.slugs],
  );
  const shown = filter === 'all' ? positions : positions.filter((position) => position.state === filter);
  // The tools act on every position of the tab shown: the tab is how several positions are chosen at once.
  const withFees = shown.filter(hasFees);
  // A full range has no range to move, so it is never one to rebalance.
  const stray = shown.filter((position) => position.state !== 'in-range' && !isFullRange(position));

  // A tool of the whole list turns while its batch is in flight; one row's action turns only that row.
  const ids = useMemo(() => shown.map((position) => ({ type: 'position' as const, id: position.id })), [shown]);
  const batch = (busy: ReturnType<typeof useBusyAny>) => (busy && busy.subjects.length > 1 ? busy : null);
  const rebalancing = batch(useBusyAny(ids, ['rebalance']));
  const claiming = batch(useBusyAny(ids, ['claim-fees']));
  const closing = batch(useBusyAny(ids, ['close']));

  const done = useRefreshHoldings();

  /**
   * Opens the preview of an action. With "Review before sending" off in the settings, an action that asks for
   * nothing beyond the user's settings, and that no limit stops, goes at once.
   */
  const run = (spec: ActionSpec) => {
    if (!sendsAtOnce(spec, preferences.confirmTransactions)) {
      setAction(spec);
      return;
    }
    // One click: the settings already say everything the action needs, and the user chose not to review it. The
    // toast and the button say it is on its way, and then how it ended, as the API reports it.
    void sendSpec(spec);
  };

  const onRow = (position: OpenPosition, kind: RowAction) => {
    if (kind === 'claim') run(claimSpec([position], preferences, done));
    if (kind === 'close') run(closeSpec([position], preferences, done));
    if (kind === 'rebalance') run(rebalanceSpec([position], preferences, done));
    if (kind === 'add') setAdding(position);
  };

  return (
    <Tabs value={filter} onValueChange={(next) => setFilter(next as Filter)} className="flex min-h-0 flex-1 flex-col">
      <SubBar className="mobile-discovery-nav h-auto flex-col items-stretch gap-0 overflow-visible px-3 md:h-13 md:flex-row md:items-center md:gap-4 md:px-5">
        <div className="h-12 shrink-0 md:h-13">
          <TabsList aria-label="Range">
            {FILTERS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {FILTER_LABEL[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto md:justify-end border-line border-t py-2 md:border-t-0 md:py-0">
          {/* Rebalance leads, as on each row; it is there only when a position shown has a range to move. */}
          {stray.length > 0 ? (
            <Tooltip content="Move every range near its edge or out of range around the price">
              <Button
                variant="chip"
                size="lg"
                disabled={rebalancing !== null}
                aria-busy={rebalancing !== null}
                onClick={() => run(rebalanceSpec(stray, preferences, done))}
              >
                {rebalancing ? <LoaderCircle aria-hidden className="animate-spin" /> : <RefreshCw aria-hidden />}
                {rebalancing ? 'Rebalancing' : 'Rebalance'}
              </Button>
            </Tooltip>
          ) : null}
          <Button
            variant="chip"
            size="lg"
            disabled={withFees.length === 0 || claiming !== null}
            aria-busy={claiming !== null}
            onClick={() => run(claimSpec(withFees, preferences, done))}
          >
            {claiming ? <LoaderCircle aria-hidden className="animate-spin" /> : <ArrowDownToLine aria-hidden />}
            {claiming ? 'Claiming' : 'Claim all'}
          </Button>
          <Button
            variant="chip"
            size="lg"
            disabled={shown.length === 0 || closing !== null}
            aria-busy={closing !== null}
            onClick={() => run(closeSpec(shown, preferences, done))}
          >
            {closing ? <LoaderCircle aria-hidden className="animate-spin" /> : <LogOut aria-hidden />}
            {closing ? 'Closing' : 'Close all'}
          </Button>
          <Tooltip content={preferences.hideBalances ? 'Show balances' : 'Hide balances'}>
            <Button
              variant="icon"
              size="icon"
              aria-label="Hide balances"
              aria-pressed={preferences.hideBalances}
              onClick={() => preferences.set({ hideBalances: !preferences.hideBalances })}
            >
              {preferences.hideBalances ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
            </Button>
          </Tooltip>
        </div>
      </SubBar>
      <TabsContent value={filter} className="flex min-h-0 flex-1 flex-col">
        <ViewState
          query={query}
          view="positions"
          fill
          isEmpty={(data) => data.positions.length === 0 && data.pending === 0}
          empty="No open positions"
          action={<FindPool />}
        >
          {({ pending }) => (
            <PageBody>
              {/* One block, so the flex column of the page body never squeezes the head of the list; a column that
                  fills the body, so a filter that leaves nothing says so in the middle of it. */}
              <div className="flex flex-1 flex-col">
                {positions.length > 0 ? (
                  <PendingPositions count={pending} className="shrink-0 border-line border-b px-5 py-3" />
                ) : null}
                <div
                  data-head
                  className={cn(
                    COLUMNS,
                    'hidden h-10 shrink-0 border-line border-b px-5 font-normal text-fg-dim text-meta lg:grid',
                  )}
                >
                  <span data-area="pool">Pool</span>
                  <span data-area="status">Status</span>
                  <span data-area="age">Age</span>
                  {/* From `lg` to `xl` the range and shape sit under the pool, so their headings are the pool's. */}
                  <span data-area="range" className="hidden xl:block">
                    Range
                  </span>
                  <span data-area="shape" className="hidden xl:block">
                    Shape
                  </span>
                  <span data-area="position">Position</span>
                  <span data-area="fees">Fees</span>
                  <span data-area="actions" />
                </div>
                {shown.length === 0 ? (
                  <EmptyState>
                    {positions.length === 0
                      ? pending > 0
                        ? pendingText(pending)
                        : scope.all
                          ? 'No open positions'
                          : 'No positions on these chains'
                      : `None ${FILTER_LABEL[filter].toLowerCase()}`}
                  </EmptyState>
                ) : (
                  <ul aria-label="Open positions">
                    {shown.map((position) => (
                      <PositionRow
                        key={position.id}
                        position={position}
                        asOf={query.data?.asOf ?? position.openedAt}
                        onAction={(kind) => onRow(position, kind)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </PageBody>
          )}
        </ViewState>
      </TabsContent>
      {action ? <ActionDialog spec={action} open onOpenChange={(open) => !open && setAction(null)} /> : null}
      {adding && AddDialog ? <AddDialog position={adding} onClose={() => setAdding(null)} onDone={done} /> : null}
    </Tabs>
  );
}

/**
 * Positions: every open position of the account, to be managed one at a time or many at once. The filter by range
 * state lives in the URL. Each action opens the same preview, filled from the user's settings.
 */
export function PositionsView({ AddDialog }: { AddDialog?: AddDialog } = {}) {
  const { density, live } = usePreferences();
  const query = usePositions(live);
  return (
    <main data-density={density} className="responsive-discover flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">Positions</h1>
      <List query={query} {...(AddDialog ? { AddDialog } : {})} />
    </main>
  );
}
