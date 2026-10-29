'use client';

import { Check, ChevronDown, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { chainOf } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { PanelLabel } from '@/components/ui/panel';
import { RadioList } from '@/components/ui/radio-list';
import { StatusPill } from '@/components/ui/status-pill';
import { notices } from '@/components/ui/toast';
import type { OperationRequest } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { useOperations, useSendOperation } from '../hooks/use-operations';
import { batchPhaseOf } from '../model/operations';

type Values = Record<string, string>;

type ActionField =
  | {
      id: string;
      kind: 'choice';
      label: string;
      options: readonly { value: string; label: string; aside?: string }[];
    }
  /**
   * A token the wallet holds (owner, 2026-10-22: the quick actions), picked from a menu that shows each with its
   * logo, its chain, what can be spent and its worth, instead of a long list of radios.
   */
  | {
      id: string;
      kind: 'token';
      label: string;
      options: readonly {
        value: string;
        symbol: string;
        logo: string | null;
        chain: string;
        amount: string;
        usd: string | null;
      }[];
    }
  /**
   * An amount of a token or of dollars. `max` is the most that can be typed, named by `maxLabel`: "Balance" by
   * default, "Available" when something is kept back, such as a gas reserve. With `max`, parts of it can be filled
   * in one press; with `priceUsd`, the amount's worth is shown under it.
   */
  | {
      id: string;
      kind: 'amount';
      label: string;
      unit: string;
      max?: string;
      maxLabel?: string;
      priceUsd?: number | null;
    }
  /** An address. `check` says what is wrong with one in words, by the rules of its chain; without it, any address. */
  | { id: string; kind: 'address'; label: string; placeholder: string; check?: (value: string) => string | null };

/** One action a user can confirm: what is asked, what will happen, and the words of its button. */
export type ActionSpec = {
  title: string;
  /** What a field starts at, when not its first option or empty: a user's setting, such as the slippage. */
  initial?: Values;
  /** What is asked before the preview. The fields may depend on what is already chosen. */
  fields: (values: Values) => readonly ActionField[];
  /** The preview: what will happen, as rows of a name and a value. */
  rows: (values: Values) => readonly { label: string; value: string }[];
  /** Why the action cannot be sent as it stands, such as a network cost above the user's limit, or null. */
  blocked?: (values: Values) => string | null;
  /** The words of the button that confirms, which name the action. */
  commit: (values: Values) => string;
  /**
   * The action on its way, with a verb ending in -ing (`Claiming fees`, `Rebalancing SOL / USDC`): the words of the
   * pending toast and of the button while it runs.
   */
  progress: (values: Values) => string;
  /** What the toast says once it went through. */
  done: (values: Values) => string;
  /** What changes on screen once it went through, when something does. */
  onConfirmed?: (values: Values) => void;
  /**
   * What is sent (`POST /v1/operations`), by the values chosen: the contract's request of the action's kind, amounts
   * in base units. What it moves and its summary are the server's to say, from the decoded transaction.
   */
  operation: (values: Values) => OperationRequest | readonly OperationRequest[];
};

type SentSpec = { first: string; ids: readonly string[]; failedToStart: boolean };
type SendSpec<Result> = (spec: ActionSpec, values?: Values) => Promise<Result | null>;

/**
 * Sends a spec with the values chosen; the API watcher reads its status. Returns the first accepted ID by default,
 * or every accepted ID and any start failure with `batch`, so a dialog can follow the whole action.
 * Null means none were accepted.
 */
export function useSendSpec(): SendSpec<string>;
export function useSendSpec(options: { batch: true }): SendSpec<SentSpec>;
export function useSendSpec(options?: { batch: true }): SendSpec<string | SentSpec> {
  const send = useSendOperation();
  return async (spec: ActionSpec, values: Values = spec.initial ?? {}) => {
    // Fail closed at the last step too: a blocked action is never sent, whichever button reached here.
    const blocked = spec.blocked?.(values);
    if (blocked) {
      notices.actionFailed(`${spec.progress(values)} did not start`, blocked);
      return null;
    }
    const made = spec.operation(values);
    const requests: readonly OperationRequest[] = Array.isArray(made) ? made : [made as OperationRequest];
    const ids: string[] = [];
    let failedToStart = false;
    for (const request of requests) {
      const id = await send({
        request,
        progress: spec.progress(values),
        done: spec.done(values),
        ...(spec.onConfirmed ? { onConfirmed: () => spec.onConfirmed?.(values) } : {}),
      });
      if (id === null) {
        failedToStart = true;
        break;
      }
      ids.push(id);
    }
    const first = ids[0];
    return first === undefined ? null : options?.batch ? { first, ids, failedToStart } : first;
  };
}

/** An exact amount as a number of millionths, or null when the text is not an amount of at most six decimals. */
const units = (text: string) => {
  const match = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(text.trim());
  return match ? BigInt((match[1] ?? '0') + (match[2] ?? '').padEnd(6, '0')) : null;
};

/** `percent` of an amount, cut to the six decimals an amount may have, without trailing zeros. */
const partOf = (max: string, percent: number) => {
  const whole = units(max);
  if (whole === null) return '';
  const part = (whole * BigInt(percent)) / 100n;
  const text = part.toString().padStart(7, '0');
  const fraction = text.slice(-6).replace(/0+$/, '');
  return `${text.slice(0, -6)}${fraction ? `.${fraction}` : ''}`;
};
const PARTS = [25, 50, 75] as const;

const chainName = (chain: string) => chainOf(chain)?.name ?? chain;

/** A token of the wallet as a row: its logo with its chain's beside it, the symbol and chain, and its balance. */
function TokenFace({ option }: { option: Extract<ActionField, { kind: 'token' }>['options'][number] }) {
  const chain = chainOf(option.chain);
  return (
    <>
      <span className="relative shrink-0">
        <Logo name={option.symbol} src={option.logo} size={28} />
        <span className="absolute -right-1 -bottom-1 rounded-tag ring-2 ring-raised">
          <Logo name={chain?.name ?? option.chain} src={chain?.logo ?? null} size={14} shape="square" />
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate font-medium text-white">{option.symbol}</span>
        <span className="truncate text-fg-dim text-meta">on {chainName(option.chain)}</span>
      </span>
      <span className="num flex shrink-0 flex-col items-end">
        <span className="text-white">{option.amount}</span>
        {option.usd ? <span className="text-fg-dim text-meta">{option.usd}</span> : null}
      </span>
    </>
  );
}

/** The token field: the chosen token as a wide row that opens the menu of the others. */
function TokenPicker({
  field,
  value,
  disabled,
  onChange,
}: {
  field: Extract<ActionField, { kind: 'token' }>;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const chosen = field.options.find((option) => option.value === value) ?? field.options[0];
  if (!chosen) return <p className="text-fg-soft text-meta">Nothing to choose from</p>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={`${field.label}: ${chosen.symbol} on ${chainName(chosen.chain)}. Change`}
          className="flex h-14 w-full items-center gap-3 rounded-control bg-fill-1 px-3 inset-ring inset-ring-edge transition-colors duration-200 ease-ui hover:bg-fill-2 disabled:opacity-60"
        >
          <TokenFace option={chosen} />
          <ChevronDown aria-hidden className="size-4 shrink-0 text-fg-dim" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
        <DropdownMenuLabel>{field.label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={chosen.value} onValueChange={onChange}>
          {field.options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              <span className="flex min-w-0 flex-1 items-center gap-3 py-1">
                <TokenFace option={option} />
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What is wrong with a field as it stands, in words, or null when it can be sent. */
const problemOf = (field: ActionField, value: string) => {
  if (field.kind === 'amount') {
    const amount = units(value);
    if (amount === null) return 'Type an amount, with at most six decimals';
    if (amount === 0n) return 'The amount is zero';
    const most = field.max === undefined ? null : units(field.max);
    return most !== null && amount > most
      ? `More than ${field.max} ${field.unit}, the ${(field.maxLabel ?? 'balance').toLowerCase()}`
      : null;
  }
  if (field.kind === 'address')
    return field.check ? field.check(value) : /^\S{26,64}$/.test(value.trim()) ? null : 'This is not an address';
  return field.options.length === 0 ? 'There is nothing to choose from' : null;
};

export function ActionContent({
  spec,
  onClose,
  onBack,
  onValues,
}: {
  spec: ActionSpec;
  onClose: () => void;
  onBack?: () => void;
  /** Told what the user typed, for a preview that asks the API with it (an add asks the pool for a quote). */
  onValues?: (values: Values) => void;
}) {
  const [typed, setTyped] = useState<Values>(spec.initial ?? {});
  useEffect(() => onValues?.(typed), [typed, onValues]);
  // Track every accepted operation; `sending` covers submission of the entire action.
  const [submission, setSubmission] = useState<SentSpec | null>(null);
  const sent = submission?.ids ?? [];
  const [sending, setSending] = useState(false);
  const operations = useOperations(sent);
  const operation = operations.length === 1 ? operations[0]?.data : undefined;
  const sendSpec = useSendSpec({ batch: true });
  const phase = sending
    ? 'Sending'
    : sent.length === 0
      ? 'edit'
      : batchPhaseOf(
          operations.map((item) => item.data?.status),
          submission?.failedToStart,
        );
  const finalized = phase === 'Confirmed' && operations.every((item) => item.data?.status === 'finalized');
  const error = operations.find((item) => item.data?.error)?.data?.error;

  // A choice starts at its first option, so the fields that depend on it are there from the start.
  const fill = (values: Values) => {
    const filled = { ...values };
    for (const field of spec.fields(values))
      if ((field.kind === 'choice' || field.kind === 'token') && filled[field.id] === undefined)
        filled[field.id] = field.options[0]?.value ?? '';
    return filled;
  };
  const values = fill(fill(typed));
  const fields = spec.fields(values);
  const problems = fields.map((field) => problemOf(field, values[field.id] ?? ''));
  const blocked = spec.blocked?.(values) ?? null;
  const valid = blocked === null && problems.every((problem) => problem === null);
  // Nothing is said to be wrong before the user typed or chose anything: an empty form is not a mistake.
  const touched = Object.keys(typed).some((id) => typed[id] !== spec.initial?.[id]);
  const set = (id: string, value: string) => setTyped((before) => ({ ...before, [id]: value }));
  const busy = phase === 'Sending' || phase === 'Confirming';
  const failed = phase === 'Failed' || phase === 'Dropped' || phase === 'Not sent';
  const step = phase;

  const confirm = async () => {
    setSending(true);
    const result = await sendSpec(spec, values);
    setSubmission(result);
    setSending(false);
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-5">
        {fields.map((field, index) => {
          const value = values[field.id] ?? '';
          // A field that was not touched yet is not told that it is empty.
          const problem = typed[field.id] ? problems[index] : null;
          return (
            <div key={field.id} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <PanelLabel>{field.label}</PanelLabel>
                {field.kind === 'amount' && field.max !== undefined ? (
                  <span className="num text-fg-muted text-meta">
                    {field.maxLabel ?? 'Balance'} {field.max} {field.unit}
                  </span>
                ) : null}
              </div>
              {field.kind === 'token' ? (
                <TokenPicker
                  field={field}
                  value={value}
                  disabled={step !== 'edit'}
                  onChange={(next) => {
                    // Another token is another amount: the one typed for the last is not carried over.
                    const amounts = fields.filter((item) => item.kind === 'amount').map((item) => [item.id, '']);
                    setTyped((before) => ({ ...before, ...Object.fromEntries(amounts), [field.id]: next }));
                  }}
                />
              ) : field.kind === 'choice' ? (
                <RadioList
                  aria-label={field.label}
                  value={value}
                  onValueChange={(next) => step === 'edit' && set(field.id, next)}
                  options={field.options.map((option) => ({
                    value: option.value,
                    label: option.label,
                    aside: option.aside ? <span className="num text-fg-muted text-meta">{option.aside}</span> : null,
                  }))}
                />
              ) : (
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={field.label}
                    aria-invalid={problem ? true : undefined}
                    inputMode={field.kind === 'amount' ? 'decimal' : 'text'}
                    placeholder={field.kind === 'amount' ? `0.00 ${field.unit}` : field.placeholder}
                    value={value}
                    disabled={step !== 'edit'}
                    onChange={(event) => set(field.id, event.target.value)}
                  />
                </div>
              )}
              {field.kind === 'amount' ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="num text-fg-dim text-meta">
                    {field.priceUsd && Number(value) > 0
                      ? `≈ $${(Number(value) * field.priceUsd).toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`
                      : ' '}
                  </span>
                  {field.max !== undefined ? (
                    <span className="flex items-center gap-1">
                      {[...PARTS, 100].map((percent) => {
                        const part = percent === 100 ? (field.max ?? '') : partOf(field.max ?? '', percent);
                        return (
                          <button
                            key={percent}
                            type="button"
                            disabled={step !== 'edit'}
                            onClick={() => set(field.id, part)}
                            className={cn(
                              'num h-6 rounded-full px-2 text-caps uppercase transition-colors duration-200 ease-ui hover:bg-fill-4 hover:text-white disabled:opacity-50',
                              value !== '' && value === part ? 'bg-fill-4 text-white' : 'bg-fill-2 text-fg-soft',
                            )}
                          >
                            {percent === 100 ? 'Max' : `${percent}%`}
                          </button>
                        );
                      })}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {problem ? <p className="text-meta text-neg">{problem}</p> : null}
            </div>
          );
        })}
        <dl className="flex flex-col">
          {step === 'edit' ? null : (
            <div className="flex h-10 items-center justify-between gap-4 border-line-soft border-b">
              <dt className="text-fg-soft">Status</dt>
              <dd>
                <span className="flex items-center gap-2">
                  {operation?.status === 'confirmed' && operation.confirmations !== null ? (
                    <span className="num text-fg-dim text-meta">
                      {operation.confirmations} {operation.confirmations === 1 ? 'confirmation' : 'confirmations'}
                    </span>
                  ) : null}
                  <StatusPill tone={step === 'Confirmed' ? 'pos' : failed ? 'neg' : 'neutral'} live={busy}>
                    {finalized ? 'Final' : step}
                  </StatusPill>
                </span>
              </dd>
            </div>
          )}
          {spec.rows(values).map((row) => (
            <div
              key={row.label}
              className="flex min-h-10 items-center justify-between gap-4 border-line-soft border-b py-2 last:border-b-0"
            >
              <dt className="shrink-0 text-fg-soft">{row.label}</dt>
              {/* A long value, such as the settings a transaction is sent with, wraps rather than being cut. */}
              <dd className="num min-w-0 text-right font-medium text-white">{row.value || '—'}</dd>
            </div>
          ))}
        </dl>
      </div>
      <footer className="flex shrink-0 flex-col gap-2.5 border-line border-t p-4">
        {blocked && step === 'edit' && (touched || fields.length === 0) ? (
          <p className="text-center text-meta text-neg">{blocked}</p>
        ) : null}
        {failed ? (
          <p role="alert" className="text-center text-meta text-neg">
            {error?.message ??
              (submission?.failedToStart
                ? 'Part of this action did not start. Other operations may have completed.'
                : sent.length > 1
                  ? 'Some operations did not go through.'
                  : 'It did not go through. Nothing changed.')}
          </p>
        ) : null}
        {step === 'Confirmed' ? (
          <Button size="full" onClick={onClose}>
            <Check aria-hidden className="text-pos" />
            Done
          </Button>
        ) : failed ? (
          <Button size="full" onClick={onClose}>
            Close
          </Button>
        ) : (
          <Button variant="commit" size="full" disabled={!valid || busy} onClick={() => void confirm()}>
            {/* While it is on its way the button turns, so the wait reads as work, not as a stuck button. */}
            {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
            {busy ? spec.progress(values) : spec.commit(values)}
          </Button>
        )}
        {step === 'edit' && onBack ? (
          <Button variant="ghost" size="full" onClick={onBack}>
            Back to edit
          </Button>
        ) : null}
      </footer>
    </>
  );
}

type ActionDialogProps = { spec: ActionSpec; open: boolean; onOpenChange: (open: boolean) => void };

/**
 * The preview and the confirmation of an action that moves funds (DESIGN.md 7, Action preview and confirmation):
 * what is asked, the rows that say what will happen, the one red button that names the action, and after it the
 * status of the action in a word, as the API reports it (`GET /v1/operations/{id}`): Sending, Confirming, Confirmed
 * with its confirmations, Final, or Failed and why. Nothing here finishes it by itself. On the mock API the
 * operations are a preview: nothing is sent.
 */
export function ActionDialog({ spec, open, onOpenChange }: ActionDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={spec.title}
        description="Review what this action will do, then confirm it"
        className="h-auto max-w-md"
      >
        {/* The body is there only while the dialog is open, so every opening starts from nothing typed. */}
        <ActionContent spec={spec} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
