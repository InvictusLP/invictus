'use client';

import { useMemo } from 'react';
import { DataTable } from '@/components/table/data-table';
import {
  POOL_COLUMN_CLASS,
  POOL_COLUMN_CLASS_ULTRA,
  type PoolRow,
  poolColumns,
} from '@/features/discover/components/pool-columns';
import { usePreferences } from '@/providers/preferences';

const ROWS: PoolRow[] = [];
const SORT = [{ id: 'tvl', desc: true }];
const noop = () => {};
const rowId = () => '';

export function DiscoverSkeleton() {
  const { density, zapUsd, zapSize, zapHold, hiddenPoolColumns } = usePreferences();
  const columns = useMemo(() => poolColumns('1d', zapUsd, zapSize, zapHold, noop), [zapUsd, zapSize, zapHold]);
  const visibility = useMemo(() => Object.fromEntries(hiddenPoolColumns.map((id) => [id, false])), [hiddenPoolColumns]);
  return (
    <DataTable
      aria-label="Loading pools"
      loading
      columns={columns}
      rows={ROWS}
      rowId={rowId}
      columnClass={zapSize === 'ultra' ? POOL_COLUMN_CLASS_ULTRA : POOL_COLUMN_CLASS}
      sorting={SORT}
      onSortingChange={noop}
      columnVisibility={visibility}
      dense={density === 'compact'}
    />
  );
}
