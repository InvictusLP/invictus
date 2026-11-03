'use client';

import { type PositionList, poolPathSchema } from '@invictus/contracts';
import { useCallback, useMemo, useState } from 'react';
import { ApiError, errorCase } from '@/api';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { ActionContent, type ActionSpec } from '@/features/actions/components/action-dialog';
import { rangeOf } from '@/features/positions/model/read';
import { formatPrice } from '@/lib/format';
import { shownValue } from '@/lib/measured';
import { poolPartsOf } from '@/lib/pool-key';
import { tokenAmountText, tokensText } from '@/lib/units';
import { usePreferences } from '@/providers/preferences';
import { usePoolDetail } from '../hooks/use-pool';
import { useZapQuote } from '../hooks/use-zap-quote';
import { addQuery, addRequest } from '../model/add';
import { depositBlocked } from '../model/deposit-preview';
import { sumOf } from '../model/prices';
import { cents } from './quote-view';

type OpenPosition = PositionList['positions'][number];

/**
 * Adds to an open position (`add`): the dollars typed are quoted by the position's pool at its range, the preview is
 * that quote, and what is sent is what was quoted. Asked again as the amount changes; nothing is sent without it.
 */
export function AddLiquidityDialog({
  position,
  onClose,
  onDone,
}: {
  position: OpenPosition;
  onClose: () => void;
  onDone: () => void;
}) {
  const preferences = usePreferences();
  const identity = useMemo(() => poolPathSchema.parse(poolPartsOf(position.pool.identity)), [position]);
  const detail = usePoolDetail(identity);
  const [dollars, setDollars] = useState(preferences.zapUsd > 0 ? String(preferences.zapUsd) : '');
  const onValues = useCallback((values: Record<string, string>) => setDollars(values.amount ?? ''), []);
  const made = detail.data
    ? addQuery(position, detail.data, dollars, preferences)
    : { problem: detail.isError ? 'The pool could not be read' : 'Reading the pool' };
  const asked = 'query' in made ? made.query : null;
  const quote = useZapQuote(identity, asked);
  const current = quote.data && !quote.waiting && !quote.isPlaceholderData && !quote.expired ? quote.data : undefined;
  const failure =
    quote.error instanceof ApiError
      ? (quote.error.reason ?? errorCase(quote.error).message)
      : quote.error
        ? errorCase(quote.error).message
        : null;
  const problem = 'problem' in made ? made.problem : failure;
  const pair = `${position.pool.base.symbol} / ${position.pool.quote.symbol}`;
  const range = rangeOf(position);
  const cost = current ? sumOf([shownValue(current.fees.networkUsd), shownValue(current.fees.platformOpenUsd)]) : null;

  const spec: ActionSpec = {
    title: `Add liquidity · ${pair}`,
    ...(preferences.zapUsd > 0 ? { initial: { amount: String(preferences.zapUsd) } } : {}),
    fields: () => [{ id: 'amount', kind: 'amount', label: 'Amount', unit: 'USD' }],
    rows: () =>
      current
        ? [
            {
              label: 'Range',
              value: range
                ? `$${formatPrice(String(range.low)) ?? range.low} – $${formatPrice(String(range.high)) ?? range.high}`
                : 'Full range',
            },
            { label: 'You pay', value: current.pays.map(tokenAmountText).join(' + ') },
            {
              label: 'Into the position',
              value: `${tokenAmountText(current.deposit.base)} + ${tokenAmountText(current.deposit.quote)}`,
            },
            {
              label: 'Least received',
              value: `${tokensText(current.minimum.base, current.deposit.base.token)} + ${tokensText(current.minimum.quote, current.deposit.quote.token)}`,
            },
            { label: 'Cost to add', value: cost === null ? 'Unknown' : cents(cost) },
          ]
        : [{ label: 'Quote', value: problem ?? 'Asking the pool' }],
    blocked: () => problem ?? (current ? depositBlocked(current, preferences) : 'Waiting for the quote of the pool'),
    commit: (values) => `Add $${values.amount ?? ''}`,
    progress: (values) => `Adding $${values.amount ?? ''} to ${pair}`,
    done: (values) => `Added $${values.amount ?? ''} to ${pair}`,
    onConfirmed: onDone,
    operation: () => (current && asked ? (addRequest(position, asked) ?? []) : []),
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={spec.title}
        description="Quoted by the pool, then sent as quoted"
        className="h-auto max-w-md"
      >
        <ActionContent spec={spec} onClose={onClose} onValues={onValues} />
      </DialogContent>
    </Dialog>
  );
}
