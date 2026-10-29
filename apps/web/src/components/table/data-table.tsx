'use client';

import {
  type Cell,
  type ColumnDef,
  type ColumnVisibilityState,
  columnVisibilityFeature,
  createColumnHelper,
  type Row,
  type RowData,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, ChevronUp } from 'lucide-react';
import {
  type ComponentType,
  type MouseEvent,
  memo,
  startTransition,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner.tsx';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';

// The table holds which column is sorted and which columns are shown. The API sorts; nothing is compared here.
const features = tableFeatures({ rowSortingFeature, columnVisibilityFeature });
type TableColumn<T extends RowData> = ColumnDef<typeof features, T>;
export const columnHelper = <T extends RowData>() => createColumnHelper<typeof features, T>();
export type { SortingState };

// The space between columns is padding inside each cell, not a gap between them: the first column stays in place while
// the others scroll sideways, and a gap would let them show through beside it.
const cellEdge = (index: number, count: number) => cn('pl-5', index === count - 1 && 'pr-5');

// A row is 72px, or 52px in a compact list: still room for the two lines of a cell.
const ROW_HEIGHT = { comfortable: 72, compact: 52 } as const;
const HEADER_HEIGHT = 40;

// Below `lg` (1024px) a list is always compact, whatever density is chosen: the virtual offsets and the rendered
// heights must be the same number, so the breakpoint is read here and not only in CSS.
const COMPACT_BELOW_LG = '(width < 1024px)';
const subscribeCompact = (notify: () => void) => {
  const query = window.matchMedia(COMPACT_BELOW_LG);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
};
const compactSnapshot = () => window.matchMedia(COMPACT_BELOW_LG).matches;
const serverCompact = () => false;

type DataTableProps<T extends RowData> = {
  columns: TableColumn<T>[];
  rows: T[];
  rowId: (row: T) => string;
  /** The layout of each column by its id: its width and how its content is aligned. */
  columnClass: Record<string, string>;
  /** What each column holds, in words, by its id: the tooltip of its header. */
  columnHint?: Record<string, string>;
  sorting: SortingState;
  onSortingChange: (next: SortingState) => void;
  /** The columns that are hidden, as `{ id: false }`. */
  columnVisibility: ColumnVisibilityState;
  /** A compact list: lower rows, so more of them fit on a screen. */
  dense?: boolean;
  loading?: boolean;
  'aria-label': string;
};

/** How long a new row is marked as new: its arrival plays once, then it is an ordinary row. */
const ARRIVAL_MS = 1500;

/**
 * The rows that were not in the list the answer before, for the moment of their arrival. The first answer has none:
 * a list that opens is not a list that changed. A row that leaves and comes back arrives again.
 */
function useArrivals(ids: readonly string[]) {
  const known = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const key = ids.join('|');
  useEffect(() => {
    const now = key === '' ? [] : key.split('|');
    const before = known.current;
    known.current = new Set(now);
    if (!before) return;
    const arrived = now.filter((id) => !before.has(id));
    if (arrived.length === 0) return;
    setFresh(new Set(arrived));
    const timer = window.setTimeout(() => setFresh(new Set()), ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return fresh;
}

/**
 * The one table every list screen is built on (DESIGN.md 7, Tables). Only the rows near the viewport are in the page.
 * A row is a positioned box, so a link inside a cell can take the whole row as its area.
 */
export function DataTable<T extends RowData>({
  columns,
  rows,
  rowId,
  columnClass,
  columnHint,
  sorting,
  onSortingChange,
  columnVisibility,
  dense = false,
  loading = false,
  ...props
}: DataTableProps<T>) {
  const compactScreen = useSyncExternalStore(subscribeCompact, compactSnapshot, serverCompact);
  const compact = dense || compactScreen;
  const rowHeight = compact ? ROW_HEIGHT.compact : ROW_HEIGHT.comfortable;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [visibleColumns, setVisibleColumns] = useState<ReadonlySet<string> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: column definitions and visibility replace the observed header elements.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const visible = new Set<string>();
    // Observe one header per column, rather than every cell. Offscreen controls are mounted before
    // horizontal scrolling reaches them; their empty slots preserve column widths and sticky rows.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.columnId;
          if (!id) continue;
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        startTransition(() =>
          setVisibleColumns((previous) =>
            previous?.size === visible.size && [...visible].every((id) => previous.has(id))
              ? previous
              : new Set(visible),
          ),
        );
      },
      { root, rootMargin: '0px 32px' },
    );
    for (const header of root.querySelectorAll('[data-column-id]')) observer.observe(header);
    return () => observer.disconnect();
  }, [columns, columnVisibility]);
  const table = useTable({
    features,
    columns,
    data: rows,
    getRowId: rowId,
    manualSorting: true,
    enableSortingRemoval: false,
    sortDescFirst: true,
    state: { sorting, columnVisibility },
    onSortingChange: (updater) => onSortingChange(typeof updater === 'function' ? updater(sorting) : updater),
  });
  const tableRows = table.getRowModel().rows;
  const fresh = useArrivals(tableRows.map((row) => row.id));
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    getItemKey: (index) => tableRows[index]?.id ?? index,
    scrollPaddingStart: HEADER_HEIGHT,
    // Few rows beyond the viewport: each row is a dozen controls, and a list is read from its top.
    overscan: compactScreen ? 1 : 3,
  });

  // Another row height moves every row: the list is measured again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: row height explicitly invalidates the stable virtualizer measurement.
  useEffect(() => virtualizer.measure(), [rowHeight]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let left = element.scrollLeft;
    const onScroll = () => {
      if (element.scrollLeft !== left) element.dataset.scrolled = 'true';
      left = element.scrollLeft;
    };
    const onEnd = () => {
      element.dataset.scrolled = 'false';
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    element.addEventListener('scrollend', onEnd);
    return () => {
      element.removeEventListener('scroll', onScroll);
      element.removeEventListener('scrollend', onEnd);
    };
  }, []);

  return (
    <div ref={scrollRef} className="pool-scroll relative min-h-0 flex-1 overflow-auto overscroll-contain">
      {loading ? <LoadingSpinner label="Loading pools" className="absolute top-3 right-3 z-40" /> : null}
      {/* biome-ignore lint/a11y/useSemanticElements: rows are positioned one by one, which table elements do not allow */}
      <div
        role="table"
        aria-busy={loading}
        aria-rowcount={loading ? undefined : tableRows.length + 1}
        className="flex w-max min-w-full flex-col"
        {...props}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: see above */}
        <div role="rowgroup" className="sticky top-0 z-30 bg-app">
          {table.getHeaderGroups().map((group) => {
            const headers = group.headers.filter((header) => header.column.getIsVisible());
            return (
              // biome-ignore lint/a11y/useSemanticElements: see above
              // biome-ignore lint/a11y/useFocusableInteractive: a header row is not interactive; its buttons are
              <div key={group.id} role="row" className="flex h-10 items-stretch border-line border-b">
                {headers.map((header, index) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: see above
                    // biome-ignore lint/a11y/useFocusableInteractive: the button inside takes the focus
                    <div
                      key={header.id}
                      data-column-id={header.column.id}
                      role="columnheader"
                      aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                      className={cn(
                        // Plain words, as the heads of every table of the terminal (owner, 2026-10-15: no capitals).
                        'flex items-center font-normal text-fg-dim text-meta',
                        cellEdge(index, headers.length),
                        index === 0 && 'sticky left-0 z-10 bg-app',
                        columnClass[header.column.id],
                      )}
                    >
                      {(() => {
                        const content = header.column.getCanSort() ? (
                          <button
                            type="button"
                            onClick={header.column.getToggleSortingHandler()}
                            className={cn(
                              'group/sort inline-flex items-center gap-1 rounded-tag transition-colors duration-200 ease-ui hover:text-white',
                              sorted && 'text-white',
                            )}
                          >
                            <table.FlexRender header={header} />
                            {/* Two chevrons, one over the other, after the label and as wide as the triangle of a figure, so
                              the label ends where the figures under it end. The lit one is the direction. */}
                            <span aria-hidden className="inline-flex w-2.5 flex-col items-center -space-y-1">
                              <ChevronUp
                                className={cn(
                                  'size-2.5 transition-colors duration-200 ease-ui',
                                  sorted === 'asc' ? 'text-white' : 'text-fg-faint group-hover/sort:text-fg-dim',
                                )}
                              />
                              <ChevronDown
                                className={cn(
                                  'size-2.5 transition-colors duration-200 ease-ui',
                                  sorted === 'desc' ? 'text-white' : 'text-fg-faint group-hover/sort:text-fg-dim',
                                )}
                              />
                            </span>
                          </button>
                        ) : (
                          <span>
                            <table.FlexRender header={header} />
                          </span>
                        );
                        const hint = columnHint?.[header.column.id];
                        return hint ? <Tooltip content={hint}>{content}</Tooltip> : content;
                      })()}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {loading ? (
          <div aria-hidden>
            {['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].map((slot) => (
              <div key={slot} className={cn('flex items-stretch border-line-soft border-b', compact ? 'h-13' : 'h-18')}>
                {table.getVisibleLeafColumns().map((column, index, visible) => (
                  <div
                    key={column.id}
                    className={cn(
                      'flex min-w-0 items-center',
                      cellEdge(index, visible.length),
                      index === 0 && 'sticky left-0 z-10 bg-app',
                      columnClass[column.id],
                    )}
                  >
                    {index === 0 ? (
                      <div className="flex items-center gap-3">
                        <div className="flex">
                          <Skeleton circle className="size-8" />
                          <span className="-ml-2.5 rounded-full ring-2 ring-app">
                            <Skeleton circle className="size-8" />
                          </span>
                        </div>
                        <div className="flex flex-col gap-2">
                          <Skeleton className="h-3.5 w-28" />
                          <Skeleton className="h-3 w-24" />
                        </div>
                      </div>
                    ) : (
                      <div className="flex w-full flex-col items-end gap-2">
                        <Skeleton className="h-3.5 w-16" />
                        <Skeleton className="h-3 w-12" />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : null}
        {/* biome-ignore lint/a11y/useSemanticElements: see above */}
        <div role="rowgroup" className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = tableRows[item.index];
            if (!row) return null;
            return (
              <TableRow
                key={row.id}
                row={row}
                data={row.original}
                index={item.index}
                start={item.start}
                columns={columns}
                columnVisibility={columnVisibility}
                columnClass={columnClass}
                visibleColumns={visibleColumns}
                dense={compact}
                fresh={fresh.has(row.id)}
                FlexRender={table.FlexRender}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

type TableRowProps<T extends RowData> = {
  row: Row<typeof features, T>;
  /** The row's data. A row is drawn again only when this is another object, or its place or the columns changed. */
  data: T;
  index: number;
  start: number;
  columns: TableColumn<T>[];
  columnVisibility: ColumnVisibilityState;
  columnClass: Record<string, string>;
  dense: boolean;
  visibleColumns: ReadonlySet<string> | null;
  /** The row came into the list with the last answer: it rises into its place. */
  fresh: boolean;
  FlexRender: ComponentType<{ cell: Cell<typeof features, T, unknown> }>;
};

function TableRowInner<T extends RowData>({
  row,
  index,
  start,
  columnClass,
  visibleColumns,
  dense,
  fresh,
  FlexRender,
}: TableRowProps<T>) {
  // Mount controls in interruptible background work after the virtualizer measures its viewport.
  // Query subscriptions and initial layout measurement otherwise force a single synchronous render.
  const renderedRow = useDeferredValue(row, null);
  const cells = renderedRow?.getAllCells().filter((cell) => cell.column.getIsVisible()) ?? [];
  return (
    // biome-ignore lint/a11y/useSemanticElements: rows are positioned one by one, which table elements do not allow
    // biome-ignore lint/a11y/useFocusableInteractive: the link inside the first cell takes the focus
    // biome-ignore lint/a11y/useKeyWithClickEvents: the press only stands in for the row's link, which keys reach
    <div
      role="row"
      aria-rowindex={index + 2}
      className={cn(
        // A row glides to its new place when the ranking changes (`row-glide`), and one that is new rises in.
        'group row-glide absolute inset-x-0 top-0 flex items-stretch border-line-soft border-b hover:bg-surface',
        'has-[[data-row-link]]:cursor-pointer',
        dense ? 'h-13' : 'h-18',
        fresh && 'row-arrive',
      )}
      style={{ transform: `translateY(${start}px)` }}
      onClick={openRow}
    >
      {cells.map((cell, cellIndex) => (
        // biome-ignore lint/a11y/useSemanticElements: see above
        <div
          key={cell.id}
          role="cell"
          className={cn(
            'flex min-w-0 items-center',
            cellEdge(cellIndex, cells.length),
            cellIndex === 0 &&
              'sticky left-0 z-30 bg-app transition-colors duration-200 ease-ui group-hover:bg-surface',
            columnClass[cell.column.id],
          )}
        >
          {(cellIndex === 0 || (visibleColumns ? visibleColumns.has(cell.column.id) : cellIndex < 2)) && (
            <FlexRender cell={cell} />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * A press anywhere on a row opens what its link opens (`data-row-link`, in the first cell, which is sticky and so
 * holds the link's area to itself), unless it landed on a control of its own, such as the Zap button, or ended a
 * selection of text.
 */
const openRow = (event: MouseEvent<HTMLDivElement>) => {
  const target = event.target as Element;
  // A control that does nothing on a press, such as the trigger of a hover card, says so with `data-row-press`.
  const control = target.closest('a, button, input, select, textarea, label, [role="button"]');
  if (control && !control.hasAttribute('data-row-press')) return;
  if (window.getSelection()?.toString()) return;
  const link = event.currentTarget.querySelector<HTMLAnchorElement>('a[data-row-link]');
  link?.dispatchEvent(
    new globalThis.MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }),
  );
};

// The table makes new row objects for every answer, so the row itself is not compared: its data is.
const TableRow = memo(
  TableRowInner,
  (before, after) =>
    before.data === after.data &&
    before.start === after.start &&
    before.index === after.index &&
    before.columns === after.columns &&
    before.columnVisibility === after.columnVisibility &&
    before.columnClass === after.columnClass &&
    before.dense === after.dense &&
    before.visibleColumns === after.visibleColumns &&
    before.fresh === after.fresh,
) as typeof TableRowInner;
