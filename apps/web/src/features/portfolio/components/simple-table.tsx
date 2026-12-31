'use client';

import { type ReactNode, useState } from 'react';
import { useMediaQuery } from '@/hooks';
import { cn } from '@/lib/cn';
import { usePreferences } from '@/providers/preferences';

export type Column<T> = {
  id: string;
  label: string;
  cell: (row: T) => ReactNode;
  /** The figure a row is about: on a phone it stands beside the row's name, and the others under it. */
  lead?: boolean;
  /** The cell of the total row under the rows, when the table has one. */
  total?: ReactNode;
};

type SimpleTableProps<T> = {
  'aria-label': string;
  /** The first column names the row and takes the width that is left; the others are figures, aligned right. */
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** A total row is drawn when the columns carry totals. */
  total?: boolean;
  /** Classes of one row, for a row marked apart: the user's own, or the last of a group. */
  rowClassName?: (row: T) => string | undefined;
  /** Keeps the layout it has while the screen is turned, such as while a dialog of a row is open. */
  hold?: boolean;
};

// A last column with no name holds only a button, and is as narrow as it. A table of three columns fits a phone.
const cellOf = (columns: readonly { label: string }[]) => (index: number) => {
  if (index === 0) return cn('pl-5 text-left', columns.length > 3 && 'min-w-56');
  return cn('w-36 pl-5 text-right', columns[index]?.label === '' ? 'last:w-18 last:pr-4' : 'last:pr-5');
};

/** A table too wide for a phone, as a list there: the name and its figure on one line, the other figures under it. */
function Stacked<T>({ columns, rows, rowKey, total, rowClassName, hold: _, ...props }: SimpleTableProps<T>) {
  const [name, ...figures] = columns;
  const lead = figures.find((column) => column.lead);
  const action = figures.find((column) => column.label === '');
  const others = figures.filter((column) => column !== lead && column !== action);
  const item = (cell: (column: Column<T>) => ReactNode) => (
    <>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">{name ? cell(name) : null}</div>
        {lead ? (
          <div className="shrink-0">
            <span className="sr-only">{lead.label} </span>
            {cell(lead)}
          </div>
        ) : null}
      </div>
      <div className="flex items-end gap-3">
        <dl className="grid flex-1 grid-cols-3 gap-3 text-meta">
          {others.map((column) => {
            const value = cell(column);
            // A zero is a figure; only a column with nothing to say is left out.
            return value === null || value === undefined ? null : (
              <div key={column.id} className="flex min-w-0 flex-col gap-0.5">
                <dt className="text-fg-muted">{column.label}</dt>
                <dd className="*:items-start *:justify-start">{value}</dd>
              </div>
            );
          })}
        </dl>
        {/* As wide in every row and in the total, so the figures stand under each other. */}
        {action ? <div className="flex min-w-9 shrink-0 justify-end">{cell(action)}</div> : null}
      </div>
    </>
  );
  const box = 'flex flex-col gap-3 border-line-soft border-b px-5 py-4 last:border-b-0';
  return (
    <ul className="flex flex-col border-line border-t" {...props}>
      {rows.map((row) => (
        <li key={rowKey(row)} className={cn('content-enter', box, rowClassName?.(row))}>
          {item((column) => column.cell(row))}
        </li>
      ))}
      {total ? <li className={cn('font-semibold text-white', box)}>{item((column) => column.total)}</li> : null}
    </ul>
  );
}

/**
 * A short table with the measures of the pool list (DESIGN.md 7, Tables): a 40px header in small capitals, rows of
 * 72px, or 52px in a compact list and below 1024px, figures aligned right, a hairline under each row. It is for a
 * list the API has already bounded and sorted; a list that can exceed a screen of rows uses the data table. A row is
 * a positioned box, so a link inside its first cell can take the whole row as its area. On a phone a table of more than
 * three columns is a list (`Stacked`), so no figure is off the screen.
 */
export function SimpleTable<T>(table: SimpleTableProps<T>) {
  const { columns, rows, rowKey, total = false, rowClassName, hold = false, ...props } = table;
  const { density } = usePreferences();
  const narrow = !useMediaQuery('(width >= 700px)');
  const [phone, setPhone] = useState(narrow);
  if (!hold && phone !== narrow) setPhone(narrow);
  const cell = cellOf(columns);
  if (phone && columns.length > 3) return <Stacked {...table} />;
  return (
    <div className="overflow-x-auto">
      <table className={cn('w-full border-collapse', columns.length > 3 && 'min-w-180')} {...props}>
        <thead>
          <tr className="h-10 border-line border-b">
            {columns.map((column, index) => (
              <th key={column.id} scope="col" className={cn('font-normal text-fg-dim text-meta', cell(index))}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={cn(
                // A row fades in as it arrives: with the table, or when a page of more is added under it.
                'content-enter h-13 border-line-soft border-b transition-colors duration-200 ease-ui hover:bg-surface',
                density === 'comfortable' && 'lg:h-18',
                rowClassName?.(row),
              )}
            >
              {columns.map((column, index) => (
                <td key={column.id} className={cn('text-num', cell(index))}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {total ? (
          <tfoot>
            <tr className="h-12 border-line border-t">
              {columns.map((column, index) => (
                <td key={column.id} className={cn('font-semibold text-num text-white', cell(index))}>
                  {column.total}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
