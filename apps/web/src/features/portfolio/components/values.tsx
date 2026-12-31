'use client';

import type { Measured } from '@invictus/schemas';
import { MeasuredValue } from '@/components/states/measured-value';
import { useMoney } from '@/hooks';
import { cn } from '@/lib/cn';
import { formatResult, formatUsd, formatUsdDollars } from '@/lib/format';
import { isExact } from '@/lib/measured';
import { usePreferences } from '@/providers/preferences';
import { shortResult } from '../model/short-result';

/** What stands in the place of an amount while balances are hidden. */
const MASK = '••••';

/**
 * Whether amounts are hidden, and a function that hides a text that is an amount. Amounts of money and of tokens
 * are hidden; shares, counts and dates are not, since they say nothing about how much there is.
 */
export const useHidden = () => {
  const { hideBalances } = usePreferences();
  return { hidden: hideBalances, mask: (text: string | null | undefined) => (hideBalances ? MASK : (text ?? '—')) };
};

function Masked({ className }: { className?: string }) {
  return (
    <span role="img" aria-label="Hidden" className={cn('num whitespace-nowrap font-medium text-fg-dim', className)}>
      {MASK}
    </span>
  );
}

/** The colour of a gain or a loss, read from the sign of the text that is written, so the two never disagree. */
const toneOf = (text: string | null) =>
  text?.startsWith('+') ? 'text-bull' : text?.startsWith('-') ? 'text-bear' : 'text-fg-strong';

/** A gain or a loss in USD: signed, and coloured by its sign; `short` is for a narrow place. Hidden, neither its size nor its sign is shown. */
export function Result({ value, short = false, className }: { value: string; short?: boolean; className?: string }) {
  const money = useMoney();
  const { hidden } = useHidden();
  if (hidden) return <Masked {...(className ? { className } : {})} />;
  const text = formatResult(value, money);
  return (
    <span className={cn('num whitespace-nowrap font-medium', toneOf(text), className)}>
      {text === null ? '—' : short ? shortResult(text) : text}
    </span>
  );
}

/** A plain amount in USD that is not a result: a value, a fee, a volume. */
export function Money({ value, className }: { value: string; className?: string }) {
  const money = useMoney();
  const { hidden } = useHidden();
  if (hidden) return <Masked {...(className ? { className } : {})} />;
  return (
    <span className={cn('num whitespace-nowrap font-medium text-white', className)}>
      {formatUsd(value, money) ?? '—'}
    </span>
  );
}

type Props = { value: Measured<string>; asOf: number };

/** A measured gain or loss. A missing one is shown in its state, never as a number. */
export function MeasuredResult({ value, asOf }: Props) {
  const money = useMoney();
  const { hidden } = useHidden();
  if (hidden) return <Masked />;
  if (isExact(value)) return <Result value={value.value} />;
  return <MeasuredValue value={value} format={(text) => formatResult(text, money)} asOf={asOf} />;
}

/** A measured amount in USD. `full` writes it in full to the dollar, for the one figure a view is about. */
export function Usd({ value, asOf, full = false }: Props & { full?: boolean }) {
  const money = useMoney();
  const { hidden } = useHidden();
  if (hidden) return <Masked />;
  return (
    <MeasuredValue
      value={value}
      format={(text) => (full ? formatUsdDollars(text, money) : formatUsd(text, money))}
      asOf={asOf}
    />
  );
}
