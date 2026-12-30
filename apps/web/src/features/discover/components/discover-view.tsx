'use client';

import { POOL_SORTS, POOL_TABS, POOL_TIMEFRAMES, type PoolSort, type PoolTab } from '@invictus/schemas';
import { Plus } from 'lucide-react';
import { parseAsStringLiteral, useQueryState, useQueryStates } from 'nuqs';
import { useCallback, useMemo, useState } from 'react';
import { errorCase } from '@/api';
import { CHAINS } from '@/components/identity/registry';
import { AnswerTime } from '@/components/states/answer-time';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { DataTable, type SortingState } from '@/components/table/data-table';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { CreatePool } from '@/features/pool/components/create-trigger';
import { useQuickZap } from '@/features/pool/hooks/use-quick-zap';
import { PageBody, SubBar } from '@/features/shell/components/frame';
import { useChainChoice } from '@/features/shell/hooks/use-chain-scope';
import { useMediaQuery, useRememberedQuery, useRememberTab } from '@/hooks';
import { routes } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePoolPage, usePrefetchPoolPage } from '../hooks/use-pool-list';
import { DEFAULT_VIEW, PAGE_SIZE } from '../model/first-page';
import { activeFilters, FILTER_PARSERS, toQuery } from './filters';
import { FiltersDrawer } from './filters-drawer';
import { ColumnsMenu, TimeframeMenu } from './list-tools';
import { POOL_COLUMN_CLASS, POOL_COLUMN_CLASS_ULTRA, type PoolRow, poolColumnHints, poolColumns } from './pool-columns';
import { ZapAmount } from './zap-amount';

// Only `all` in 0.1; a tab the contract adds gets its label and hint here.
const TAB_LABEL: Record<PoolTab, string> = { all: 'All' };
const TAB_HINT: Record<PoolTab, string> = { all: 'All pools' };
const NO_ROWS: PoolRow[] = [];
const NO_CURSORS: string[] = [];

const rowId = (pool: PoolRow) =>
  [
    pool.identity.chain,
    pool.identity.protocol,
    pool.identity.variant,
    pool.identity.deployment,
    pool.identity.poolKey.value,
  ].join('/');

/**
 * Discover: the pool list. The tab, the timeframe, the sort, the chain and the filters live in the URL, so a link
 * carries the view. Every state of the list is a real one: loading ends, an empty list says so, and a failure says
 * what failed.
 */
// The order and the timeframe of the list are kept as well as linked (`useRememberedQuery`).
const SORT = parseAsStringLiteral(POOL_SORTS);
const DIRECTION = parseAsStringLiteral(['asc', 'desc'] as const);
const TIMEFRAME = parseAsStringLiteral(POOL_TIMEFRAMES);

export function DiscoverView() {
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(POOL_TABS).withDefault(DEFAULT_VIEW.tab));
  useRememberTab(routes.discover, tab);

  const [sort, setSort] = useRememberedQuery('sort', SORT, DEFAULT_VIEW.sort);
  const [direction, setDirection] = useRememberedQuery('dir', DIRECTION, DEFAULT_VIEW.direction);
  const [chainSlug] = useChainChoice();
  const [filters, setFilters] = useQueryStates(FILTER_PARSERS);
  const { hiddenPoolColumns, zapUsd, zapSize, zapHold, density, set } = usePreferences();
  const phone = !useMediaQuery('(width >= 768px)');
  const quickZap = useQuickZap();
  const [timeframe, setTimeframe] = useRememberedQuery('tf', TIMEFRAME, DEFAULT_VIEW.timeframe);
  const chain = CHAINS.filter((item) => chainSlug.includes(item.id));
  const chainScope = chain.map((item) => item.id).join(',') || undefined;

  // What the list is for, before any filter: the choices of the filters are read for it.
  const scope = useMemo(() => ({ tab, timeframe, chain: chainScope }), [tab, timeframe, chainScope]);
  const query = useMemo(() => ({ ...scope, sort, direction, ...toQuery(filters) }), [scope, sort, direction, filters]);

  // The cursors of the pages gone through, kept with the view they belong to: another tab, sort or filter is another
  // list, and it starts at its first page. The cursor at place n starts page n + 2.
  const view = JSON.stringify(query);
  const [trail, setTrail] = useState<{ view: string; cursors: string[] }>({ view, cursors: [] });
  const cursors = trail.view === view ? trail.cursors : NO_CURSORS;
  const pageNumber = cursors.length + 1;
  const page = usePoolPage(query, cursors[cursors.length - 1]);
  const prefetch = usePrefetchPoolPage(query);

  // The pools as they came: one that did not change since the last answer is the same object, and its row is kept.
  const rows: PoolRow[] = page.data?.items ?? NO_ROWS;
  // Stable for a timeframe and an amount: the table rebuilds its model whenever its columns change.
  const columns = useMemo(
    () => poolColumns(timeframe, zapUsd, zapSize, zapHold, quickZap),
    [timeframe, zapUsd, zapSize, zapHold, quickZap],
  );
  const columnHints = useMemo(() => poolColumnHints(timeframe), [timeframe]);
  const columnVisibility = useMemo(
    () => Object.fromEntries(hiddenPoolColumns.map((id) => [id, false])),
    [hiddenPoolColumns],
  );
  const sorting = useMemo<SortingState>(() => [{ id: sort, desc: direction === 'desc' }], [sort, direction]);
  const onSortingChange = useCallback(
    (next: SortingState) => {
      const [first] = next;
      if (!first) return;
      void setSort(first.id as PoolSort);
      void setDirection(first.desc ? 'desc' : 'asc');
    },
    [setSort, setDirection],
  );

  const nextCursor = page.data?.nextCursor;
  const first = (pageNumber - 1) * PAGE_SIZE + 1;
  const total = page.data?.total;
  // A list read by cursor knows one thing ahead: whether a page follows this one.
  const lastPage = pageNumber + (nextCursor ? 1 : 0);

  const filtered = activeFilters(filters) > 0;

  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as PoolTab)} asChild>
      <main data-density={density} className="responsive-discover flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">Discover</h1>
        {/* Below `md` the tabs and the tools are two rows; from `md` they share one. */}
        <SubBar className="mobile-discovery-nav h-auto flex-col items-stretch gap-0 overflow-visible px-3 md:h-12 md:flex-row md:items-center md:gap-4 lg:h-13 lg:px-5">
          <div className="h-12 shrink-0 md:max-lg:w-75 lg:h-13">
            <TabsList aria-label="Pool list">
              {POOL_TABS.map((value) => (
                <Tooltip key={value} content={TAB_HINT[value]} side="bottom">
                  <TabsTrigger value={value}>{TAB_LABEL[value]}</TabsTrigger>
                </Tooltip>
              ))}
            </TabsList>
          </div>
          <div className="flex shrink-0 items-center justify-between gap-1 border-line border-t py-2 md:border-t-0 lg:gap-2 lg:py-0">
            <ZapAmount />
            <div className="ml-auto flex items-center gap-1 lg:gap-2">
              <TimeframeMenu value={timeframe} onChange={setTimeframe} />
              <ColumnsMenu hidden={hiddenPoolColumns} onChange={(hidden) => set({ hiddenPoolColumns: hidden })} />
            </div>
            <FiltersDrawer value={filters} timeframe={timeframe} scope={scope} onChange={setFilters} />
            {/* The page's one action, at the end of its tools: a pool of any token. On a phone it is
                one more icon of the row, with no glow of its own. */}
            <CreatePool
              trigger={(triggerProps) =>
                phone ? (
                  <Button variant="icon" size="icon" aria-label="Create pool" {...triggerProps}>
                    <Plus aria-hidden />
                  </Button>
                ) : (
                  <span className="glow-edge flex rounded-full">
                    <Button variant="chip" size="lg" aria-label="Create pool" {...triggerProps}>
                      <Plus aria-hidden />
                      Create pool
                    </Button>
                  </span>
                )
              }
            />
          </div>
        </SubBar>

        <TabsContent value={tab} className="flex min-h-0 flex-1 flex-col">
          {page.isPending ? (
            <DataTable
              aria-label="Pools"
              columns={columns}
              rows={[]}
              loading
              rowId={rowId}
              columnClass={zapSize === 'ultra' ? POOL_COLUMN_CLASS_ULTRA : POOL_COLUMN_CLASS}
              columnHint={columnHints}
              sorting={sorting}
              onSortingChange={onSortingChange}
              columnVisibility={columnVisibility}
              dense={density === 'compact'}
            />
          ) : page.isError && rows.length === 0 ? (
            <PageBody>
              <ErrorState
                title="The pool list could not be loaded"
                error={page.error}
                onRetry={() => void page.refetch()}
              />
            </PageBody>
          ) : rows.length === 0 ? (
            <PageBody>
              <EmptyState
                action={
                  filtered ? (
                    <Button variant="quiet" onClick={() => setFilters(null)}>
                      Reset filters
                    </Button>
                  ) : undefined
                }
              >
                {filtered
                  ? 'No pools pass these filters.'
                  : chain.length > 0
                    ? `No pools on ${chain.map((item) => item.name).join(', ')} match this view.`
                    : 'No pools match this view.'}
              </EmptyState>
            </PageBody>
          ) : (
            <AnswerTime value={page.data?.asOf ?? 0}>
              <DataTable
                aria-label="Pools"
                columns={columns}
                rows={rows}
                rowId={rowId}
                columnClass={zapSize === 'ultra' ? POOL_COLUMN_CLASS_ULTRA : POOL_COLUMN_CLASS}
                columnHint={columnHints}
                sorting={sorting}
                onSortingChange={onSortingChange}
                columnVisibility={columnVisibility}
                dense={density === 'compact'}
              />
            </AnswerTime>
          )}

          {/* Reserve the pager while the first page is pending. */}
          {page.isPending ? (
            <div aria-hidden className="h-12 shrink-0" />
          ) : rows.length > 0 ? (
            <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-line border-t px-3 text-fg-soft md:px-5">
              <span className="flex min-w-0 items-center gap-3 text-meta">
                <span className="num min-w-0 truncate whitespace-nowrap">
                  <span className="hidden md:inline">Showing </span>
                  <strong className="font-semibold text-white">
                    {first.toLocaleString('en-US')}–{(first + rows.length - 1).toLocaleString('en-US')}
                  </strong>
                  {/* The total is a figure the API has stored. When it has none, none is written. */}
                  {typeof total === 'number' ? (
                    <>
                      {' '}
                      of <strong className="font-semibold text-white">{total.toLocaleString('en-US')}</strong> pools
                    </>
                  ) : null}
                </span>
                {page.isError && rows.length > 0 ? (
                  <span role="alert" className="truncate text-neg">
                    Not updating: {errorCase(page.error).code} {errorCase(page.error).reason}
                  </span>
                ) : null}
              </span>
              <Pagination
                aria-label="Pages of the pool list"
                page={pageNumber}
                last={lastPage}
                busy={page.isPlaceholderData}
                // A page gone through starts at the cursor before it; the next one at the cursor of this answer.
                onIntent={(target) => prefetch(target <= pageNumber ? cursors[target - 2] : (nextCursor ?? undefined))}
                onPage={(target) =>
                  setTrail({
                    view,
                    cursors:
                      target <= pageNumber
                        ? cursors.slice(0, target - 1)
                        : nextCursor
                          ? [...cursors, nextCursor]
                          : cursors,
                  })
                }
              />
            </div>
          ) : null}
        </TabsContent>
      </main>
    </Tabs>
  );
}
