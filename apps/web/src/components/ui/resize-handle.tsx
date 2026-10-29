'use client';

import { Separator } from 'react-resizable-panels';
import { cn } from '@/lib/cn';

/** A direct child of Group. Workstations use an invisible hit area; other layouts can show the grip. */
export function ResizeHandle({
  across = false,
  touch = false,
  quiet = false,
  label,
}: {
  across?: boolean;
  touch?: boolean;
  quiet?: boolean;
  label?: string;
}) {
  return (
    <Separator
      aria-label={label}
      className={cn(
        'group/handle relative outline-none focus-visible:inset-ring focus-visible:inset-ring-ring',
        across ? (touch ? (quiet ? 'h-1' : 'h-6') : quiet ? 'h-2' : 'h-4') : quiet ? 'w-2' : 'w-4',
      )}
    >
      {!quiet ? (
        <span
          aria-hidden
          className={cn(
            'absolute rounded-full bg-transparent transition-colors duration-200 ease-ui group-hover/handle:bg-line-hover group-focus-visible/handle:bg-white group-data-[separator=active]/handle:bg-white',
            touch && 'bg-line-hover',
            across
              ? 'top-1/2 left-1/2 h-0.5 w-8 -translate-x-1/2 -translate-y-1/2'
              : 'top-1/2 left-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2',
          )}
        />
      ) : null}
    </Separator>
  );
}
