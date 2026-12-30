'use client';

import type { DepositFund, PoolDetail } from '@invictus/schemas';
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import { Logo } from '@/components/identity/logo';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatUsdCents } from '@/lib/format';
import { logoSrc } from '@/lib/logos';
import { amountText } from '../model/deposit';

type Token = Pick<PoolDetail['pool']['base'], 'symbol' | 'logo'>;

/** What a zap pays with: the chain's native coin or its stable coin. */
export type ZapCoin = Exclude<DepositFund, 'tokens'>;

/**
 * The one small button of the trade panel: a share of the balance, a step from the price, a reset.
 * Square and quiet, without a ring, so the figures around it stay the loudest thing.
 */
export const CHIP =
  'num inline-flex h-6 shrink-0 items-center justify-center rounded-seg bg-fill-2 px-2 font-medium text-caps text-fg-dim transition-colors duration-200 ease-ui hover:bg-fill-4 hover:text-white disabled:pointer-events-none disabled:opacity-40';

/** The box of every field of the trade panel: an amount, a target, an edge of the range. */
export const FIELD =
  'flex flex-col gap-2 rounded-panel bg-well px-4 py-3 inset-ring inset-ring-line transition duration-200 ease-ui focus-within:inset-ring-line-hover';

/** The figure typed into a field, the loudest text of the panel. */
export const FIELD_INPUT =
  'num h-9 w-full min-w-0 bg-transparent font-semibold text-title text-white outline-none placeholder:text-fg-faint';

/** Digits and one point, as an amount is typed. */
export const decimalText = (text: string) =>
  text
    .replace(/[^\d.]/g, '')
    .replace(/(\..*)\./g, '$1')
    .slice(0, 24);

/**
 * The row above a field: what it is at the left; at the right what the wallet holds of its token (pressed, it fills
 * the whole of it), and anything the field adds there, such as the way to swap for more.
 */
export function FieldHead({
  label,
  htmlFor,
  balance,
  onFill,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  /** What the wallet holds, or null when it is not known (signed out); absent where a balance means nothing. */
  balance?: number | null;
  onFill?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-6 items-center justify-between gap-3 text-meta">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="truncate text-fg-dim">
          {label}
        </label>
      ) : (
        <span className="truncate text-fg-dim">{label}</span>
      )}
      <span className="flex shrink-0 items-center gap-2">
        {balance === undefined ? null : (
          <span className="num flex items-center gap-1 text-fg-dim">
            Bal
            {balance === null ? (
              <span>—</span>
            ) : onFill ? (
              <button
                type="button"
                onClick={onFill}
                disabled={balance <= 0}
                className="text-fg-soft underline-offset-2 transition-colors duration-200 ease-ui hover:text-white hover:underline disabled:pointer-events-none"
              >
                {amountText(balance) || '0'}
              </button>
            ) : (
              <span className="text-fg-soft">{amountText(balance) || '0'}</span>
            )}
          </span>
        )}
        {children}
      </span>
    </div>
  );
}

/**
 * The token of a field, at its right: a button with a chevron where another can be chosen, else the same badge, still.
 */
export function TokenBadge({
  token,
  className,
  ...props
}: { token: Token } & Omit<ComponentProps<'button'>, 'children'>) {
  const content = (
    <>
      <Logo name={token.symbol} src={logoSrc(token.logo)} size={20} />
      <span className="max-w-24 truncate font-semibold text-white">{token.symbol}</span>
    </>
  );
  const base = 'flex h-8 shrink-0 items-center gap-1.5 rounded-pill bg-raised pr-3 pl-1.5 inset-ring inset-ring-line';
  if (!props.onClick) return <span className={cn(base, className)}>{content}</span>;
  return (
    <button
      type="button"
      className={cn(
        base,
        'pr-2 transition duration-200 ease-ui hover:bg-fill-4 hover:inset-ring-line-hover data-[state=open]:inset-ring-line-hover',
        className,
      )}
      {...props}
    >
      {content}
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-fg-dim" />
    </button>
  );
}

/** The line under a field's figure: its worth (or what is wrong) at the left, the chips at the right. */
export function FieldFoot({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-2 text-meta">
      <span className="wrap-anywhere min-w-0 text-fg-dim">{children}</span>
      {aside}
    </div>
  );
}

type AmountRowProps = {
  /** What the field is: "You pay", or the part of the deposit this token is. */
  label: ReactNode;
  token: Token;
  /** What stands at the right of the figure in place of the token's badge, such as the coin a zap pays with. */
  tokenSlot?: ReactNode;
  /** The name of the input for a screen reader. */
  name: string;
  value: string;
  onChange: (text: string) => void;
  /** The balance that can be used, or null when it is not known (signed out). */
  balance: number | null;
  /** The amount's worth in US dollars, for the line under it. */
  worth: number | null;
  /** What is wrong with the amount, in red in place of its worth. */
  error?: string | null;
  /** False when the range does not take this token: the field dims until it is typed into. */
  active?: boolean;
  chips: readonly number[];
  onChip: (percent: number) => void;
  /** What the head adds after the balance, such as the way to swap for more of the token. */
  extra?: ReactNode;
};

/**
 * The amount field of the trade panel (one field for Zap, Deposit, Swap and Limit): what it is and
 * the balance above it; inside, the figure and the token, then its worth and the chips for 25, 50, 75 percent and MAX.
 */
export function AmountRow({
  label,
  token,
  tokenSlot,
  name,
  value,
  onChange,
  balance,
  worth,
  error = null,
  active = true,
  chips,
  onChip,
  extra,
}: AmountRowProps) {
  // One id per field: the deposit and the swap can both hold a field of the same token.
  const id = useId();
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 transition-opacity duration-200 ease-ui focus-within:opacity-100',
        !active && 'opacity-60 hover:opacity-100',
      )}
    >
      <FieldHead label={label} htmlFor={id} balance={balance} onFill={() => onChip(100)}>
        {extra}
      </FieldHead>
      <div className={cn(FIELD, error && 'inset-ring-neg/50 focus-within:inset-ring-neg/70')}>
        <div className="flex items-center gap-3">
          <input
            id={id}
            aria-label={name}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.0"
            value={value}
            onChange={(event) => onChange(decimalText(event.target.value))}
            className={FIELD_INPUT}
          />
          {tokenSlot ?? <TokenBadge token={token} />}
        </div>
        <FieldFoot
          aside={
            chips.length ? (
              <span data-balance-chips className="flex shrink-0 items-center gap-1">
                {chips.map((percent) => (
                  <button key={percent} type="button" onClick={() => onChip(percent)} className={CHIP}>
                    {percent === 100 ? 'MAX' : `${percent}%`}
                  </button>
                ))}
              </span>
            ) : null
          }
        >
          {error ? (
            <span className="text-neg">{error}</span>
          ) : (
            <span className="num">{(worth === null ? null : formatUsdCents(worth.toFixed(2))) ?? '—'}</span>
          )}
        </FieldFoot>
      </div>
    </div>
  );
}

export type TradeAction = {
  label: string;
  run: () => void;
  disabled: boolean;
  /** Work under way: `named` keeps the words beside the ring, `quiet` leaves them to a screen reader. */
  busy?: 'named' | 'quiet';
};

/** The foot of the trade panel: why the settings stop it, in full, over the one button. */
export function TradeFooter({ action, blocked = null }: { action: TradeAction; blocked?: string | null }) {
  return (
    <footer className="flex shrink-0 flex-col gap-2 border-line border-t p-4">
      {blocked ? (
        <p role="alert" className="text-center text-meta text-neg">
          {blocked}
        </p>
      ) : null}
      <Button
        variant="commit"
        size="full"
        // A button at work keeps the focus, which a disabled one loses: a review that closes returns to it.
        disabled={action.disabled && !action.busy}
        aria-disabled={action.busy ? true : undefined}
        aria-busy={Boolean(action.busy)}
        aria-label={action.busy === 'quiet' ? action.label : undefined}
        className={action.busy ? 'pointer-events-none bg-fill-3 bg-none text-fg-dim shadow-none' : undefined}
        onClick={action.busy ? undefined : action.run}
      >
        {action.busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
        {action.busy === 'quiet' ? null : action.label}
      </Button>
    </footer>
  );
}
