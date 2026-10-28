'use client';

import { ChevronDown, Columns3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { POOL_TIMEFRAMES, type PoolTimeframe } from '@/internal/schemas/public';

const TIMEFRAME_NAME: Record<PoolTimeframe, string> = {
  '5m': '5 minutes',
  '15m': '15 minutes',
  '30m': '30 minutes',
  '1h': '1 hour',
  '4h': '4 hours',
  '1d': '1 day',
};

/** The timeframe of the change, volume, fees and trend: one choice from a menu. */
export function TimeframeMenu({ value, onChange }: { value: PoolTimeframe; onChange: (next: PoolTimeframe) => void }) {
  return (
    <DropdownMenu>
      <Tooltip content="Timeframe for change, volume, fees and trend">
        <DropdownMenuTrigger asChild>
          <Button variant="chip" size="lg" aria-label={`${value}, Timeframe: ${TIMEFRAME_NAME[value]}`}>
            <span className="num">{value}</span>
            {/* Turns to point up while its menu is open. */}
            <ChevronDown
              aria-hidden
              className="text-fg-soft transition-transform duration-250 ease-ui in-data-[state=open]:rotate-180"
            />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Timeframe</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as PoolTimeframe)}>
          {POOL_TIMEFRAMES.map((timeframe) => (
            <DropdownMenuRadioItem key={timeframe} value={timeframe}>
              <span className="num flex-1">
                <span aria-hidden>{timeframe}</span>
                <span className="sr-only">{TIMEFRAME_NAME[timeframe]}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The columns a user may hide, in the order of the table and named as its headings are. Pool, price and the action
 * are always shown.
 */
const OPTIONAL_COLUMNS = [
  { id: 'trend', label: 'Trend' },
  { id: 'marketCap', label: 'MCap' },
  { id: 'age', label: 'Age' },
  { id: 'tvl', label: 'TVL' },
  { id: 'volume', label: 'Volume' },
  { id: 'fees', label: 'Fees' },
  { id: 'apr', label: 'APR' },
] as const;

type ColumnsMenuProps = { hidden: readonly string[]; onChange: (hidden: string[]) => void };

/** Which metrics the list shows: an icon that opens a menu. The menu stays open, so several can be changed at once. */
export function ColumnsMenu({ hidden, onChange }: ColumnsMenuProps) {
  return (
    <DropdownMenu>
      <Tooltip content="Show or hide columns">
        <DropdownMenuTrigger asChild>
          <Button variant="icon" size="icon" aria-label="Columns">
            <Columns3 aria-hidden />
          </Button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Columns</DropdownMenuLabel>
        {OPTIONAL_COLUMNS.map((column) => {
          const shown = !hidden.includes(column.id);
          return (
            <DropdownMenuCheckboxItem
              key={column.id}
              checked={shown}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={() => onChange(shown ? [...hidden, column.id] : hidden.filter((id) => id !== column.id))}
            >
              <span className="flex-1">{column.label}</span>
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
