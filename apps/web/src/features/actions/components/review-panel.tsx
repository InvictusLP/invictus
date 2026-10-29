'use client';

import type { OperationReview } from '@invictus/contracts';
import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { MeasuredValue } from '@/components/states/measured-value';
import { Checkbox } from '@/components/ui/checkbox';
import { formatUsdCents } from '@/lib/format';
import { tokenAmountText } from '@/lib/units';
import { STEP_LABEL } from '../model/steps';

const usd = (value: string) => formatUsdCents(value) ?? '—';
const ROW = 'flex min-h-9 items-center justify-between gap-4 border-line-soft border-b py-1.5 last:border-b-0';

/** One line of the review: a label and what the API said of it. */
function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={ROW}>
      <dt className="shrink-0 text-fg-soft">{label}</dt>
      <dd className="num min-w-0 text-right text-white">{children}</dd>
    </div>
  );
}

/**
 * What the API built, decoded and simulated for one operation, as the user confirms it once (ADR-0111): the steps to
 * sign, what leaves and arrives, the least it may come to, the fees and bounds, warnings, and every acknowledgement,
 * each ticked before the confirmation can go. Display only: nothing here is signed.
 */
export function ReviewPanel({
  review,
  asOf,
  problem,
  acknowledged,
  onAcknowledge,
}: {
  review: OperationReview;
  asOf: number;
  /** Why it cannot be confirmed here (`reviewProblem`), or null. */
  problem: string | null;
  acknowledged: ReadonlySet<string>;
  onAcknowledge: (id: string, ticked: boolean) => void;
}) {
  const id = useId();
  const amounts = (items: OperationReview['pays']) => (items.length ? items.map(tokenAmountText).join(' + ') : '—');
  const { fees, bounds } = review;
  return (
    <section aria-label="Review" className="flex flex-col gap-3 rounded-panel bg-well p-3 inset-ring inset-ring-line">
      <dl className="flex flex-col">
        <Line label={review.transactions.length === 1 ? 'To sign' : `To sign, ${review.transactions.length} steps`}>
          {review.transactions.map((transaction) => STEP_LABEL[transaction.step]).join(' → ')}
        </Line>
        <Line label="You pay">{amounts(review.pays)}</Line>
        <Line label="You receive">{amounts(review.receives)}</Line>
        <Line label="At least">{amounts(review.minimum)}</Line>
        <Line label="Network">
          <MeasuredValue value={fees.networkUsd} format={usd} asOf={asOf} />
        </Line>
        <Line label="Platform fee">
          <MeasuredValue value={fees.platformFeeUsd} format={usd} asOf={asOf} />
        </Line>
        <Line label="Slippage, price impact">
          {bounds.slippagePercent}% ·{' '}
          <MeasuredValue value={bounds.priceImpactPercent} format={(text) => `${text}%`} asOf={asOf} />
        </Line>
        <Line label="Route">{review.private ? 'Private' : 'Public mempool'}</Line>
      </dl>
      {review.warnings.length || review.dustNote ? (
        <ul className="flex flex-col gap-1.5">
          {[...review.warnings, ...(review.dustNote ? [review.dustNote] : [])].map((warning) => (
            <li key={warning} className="flex gap-2 text-caution text-meta">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {warning}
            </li>
          ))}
        </ul>
      ) : null}
      {review.acknowledgements.map((item) => (
        <label key={item.id} htmlFor={`${id}-${item.id}`} className="flex items-start gap-2 text-meta text-fg">
          <Checkbox
            id={`${id}-${item.id}`}
            checked={acknowledged.has(item.id)}
            onCheckedChange={(checked) => onAcknowledge(item.id, checked === true)}
          />
          {item.text}
        </label>
      ))}
      {problem ? (
        <p role="alert" className="text-meta text-neg">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
