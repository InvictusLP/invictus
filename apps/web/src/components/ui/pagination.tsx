'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';
import { pageItems } from '@/lib/page-items';
import { Tooltip } from './tooltip';

const step =
  'inline-flex size-8 items-center justify-center rounded-full text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4';

type PaginationProps = {
  /** The page shown, from 1. */
  page: number;
  /** The last page there is, as far as it is known: at least the page shown. */
  last: number;
  /** True while another page is being read: the steps wait for it. */
  busy?: boolean;
  onPage: (page: number) => void;
  /** The pointer or the focus reached the step to this page: a caller may read the page ahead. */
  onIntent?: (page: number) => void;
  'aria-label': string;
};

/**
 * The page steps under a list (DESIGN.md 7, Pagination): an arrow each way and five page numbers between them, the
 * current page in the middle where it can be.
 */
export function Pagination({ page, last, busy = false, onPage, onIntent, ...props }: PaginationProps) {
  const hasNext = page < last;
  return (
    <nav className="flex shrink-0 items-center gap-1" {...props}>
      <Tooltip content={page === 1 ? 'First page' : 'Previous page'}>
        {/* Off by `aria-disabled`, so it still takes the focus and its tooltip can say why. */}
        <button
          type="button"
          aria-label="Previous page"
          aria-disabled={page === 1 || busy}
          onClick={() => page > 1 && !busy && onPage(page - 1)}
          className={cn(step, (page === 1 || busy) && 'opacity-35 hover:bg-transparent hover:text-fg-soft')}
        >
          <ChevronLeft aria-hidden />
        </button>
      </Tooltip>
      {pageItems(page, last).map((item) => (
        <Tooltip key={item} content={item === page ? `Page ${item}, shown now` : `Go to page ${item}`}>
          <button
            type="button"
            aria-label={`Page ${item}`}
            aria-current={item === page ? 'page' : undefined}
            disabled={busy && item !== page}
            onClick={() => item !== page && onPage(item)}
            onPointerEnter={() => item !== page && onIntent?.(item)}
            onFocus={() => item !== page && onIntent?.(item)}
            className={cn(
              step,
              'num w-auto min-w-8 px-2 font-medium text-meta',
              item !== page && 'hidden md:inline-flex',
              item === page &&
                'cursor-default bg-raised font-semibold text-white inset-ring inset-ring-edge hover:bg-raised',
            )}
          >
            {item}
          </button>
        </Tooltip>
      ))}
      <Tooltip content={hasNext ? 'Next page' : 'Last page'}>
        <button
          type="button"
          aria-label="Next page"
          aria-disabled={!hasNext || busy}
          onClick={() => hasNext && !busy && onPage(page + 1)}
          onPointerEnter={() => hasNext && onIntent?.(page + 1)}
          onFocus={() => hasNext && onIntent?.(page + 1)}
          className={cn(step, (!hasNext || busy) && 'opacity-35 hover:bg-transparent hover:text-fg-soft')}
        >
          <ChevronRight aria-hidden />
        </button>
      </Tooltip>
    </nav>
  );
}
