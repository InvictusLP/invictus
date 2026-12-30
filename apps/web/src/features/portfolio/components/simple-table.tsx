'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { usePreferences } from '@/providers/preferences';

export type Column<T> = {
  id: string;
  label: string;
  cell: (row: T) => ReactNode;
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
};

// A last column with no name holds only a button, and is as narrow as it. A table of three columns fits a phone.
const cellOf = (columns: readonly { label: string }[]) => (index: number) => {
  if (index === 0) return cn('pl-5 text-left', columns.length > 3 && 'min-w-56');
  return cn('w-36 pl-5 text-right', columns[index]?.label === '' ? 'last:w-18 last:pr-4' : 'last:pr-5');
};

/**
 * A short table with the measures of the pool list (DESIGN.md 7, Tables): a 40px header in small capitals, rows of
 * 72px, or 52px in a compact list and below 1024px, figures aligned right, a hairline under each row. It is for a
 * list the API has already bounded and sorted; a list that can exceed a screen of rows uses the data table. A row is
 * a positioned box, so a link inside its first cell can take the whole row as its area.
 */
export function SimpleTable<T>({ columns, rows, rowKey, total = false, rowClassName, ...props }: SimpleTableProps<T>) {
  const { density } = usePreferences();
  const cell = cellOf(columns);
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
