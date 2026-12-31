'use client';

import { Zap } from 'lucide-react';
import { useId } from 'react';
import { Tooltip } from '@/components/ui/tooltip';
import { ZAP_MAX_USD } from '@/lib/preference-values';
import { usePreferences } from '@/providers/preferences';

/**
 * The amount a zap starts with, in US dollars: one control in two parts. On the left the bolt and its name; on the
 * right, past a hairline, the amount, which is edited in place. The field always holds a whole amount: emptied, it
 * reads 0, and a zap of 0 opens the pool without an amount.
 */
export function ZapAmount() {
  const { zapUsd, set } = usePreferences();
  const id = useId();

  const onChange = (next: string) => {
    // Only digits count, a leading zero is dropped, and nothing typed is the amount 0.
    const amount = Number(next.replace(/\D/g, '').slice(0, 8));
    set({ zapUsd: Math.min(amount, ZAP_MAX_USD) });
  };

  return (
    <Tooltip content="USD per zap">
      <label
        htmlFor={id}
        className="flex h-9 shrink-0 cursor-text items-stretch overflow-hidden rounded-full bg-surface inset-ring inset-ring-line transition duration-200 ease-ui focus-within:inset-ring-ring hover:inset-ring-line-hover"
      >
        <span className="flex items-center gap-1.5 pr-3 pl-3 font-medium text-white">
          <Zap aria-hidden className="size-4 fill-current text-accent" />
          <span aria-hidden className="hidden md:inline">
            Zap
          </span>
          <span className="sr-only">Zap amount in US dollars</span>
        </span>
        <span className="num flex items-center border-line border-l pr-3.5 pl-3 font-semibold text-white">
          <span aria-hidden className="text-fg-soft">
            $
          </span>
          <input
            id={id}
            inputMode="numeric"
            autoComplete="off"
            value={String(zapUsd)}
            onChange={(event) => onChange(event.target.value)}
            // As wide as what is typed.
            className="num w-12 min-w-0 md:field-sizing-content md:w-auto md:min-w-3 bg-transparent font-semibold text-white outline-none focus-visible:outline-none"
          />
        </span>
      </label>
    </Tooltip>
  );
}
