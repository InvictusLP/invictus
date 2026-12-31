'use client';

import type { Operation, OperationRequest, OperationReview } from '@invictus/schemas';
import { Check, ChevronDown, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorCase } from '@/api';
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
import { cn } from '@/lib/cn';
import { usePreferences } from '@/providers/preferences';
import {
  abandonOperation,
  type Progress,
  useConfirmOperation,
  useOperations,
  usePrepareOperation,
} from '../hooks/use-operations';
import { batchPhaseOf } from '../model/operations';
import { limitProblem, reviewProblem } from '../model/review';
import { ReviewPanel } from './review-panel';

type Values = Record<string, string>;

type ActionField =
  | {
      id: string;
      kind: 'choice';
      label: string;
      options: readonly { value: string; label: string; aside?: string }[];
    }
  /**
   * A token the wallet holds (the quick actions), picked from a menu that shows each with its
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
  /** The open positions it acts on: it is offered only while each of them is listed. */
  positionIds?: readonly string[];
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

/** The operations an action confirmed, and whether one of them did not start (the rest were then not signed). */
type Submission = { ids: readonly string[]; failedToStart: boolean };

/** Every request a spec sends with the values chosen: one, or one per subject of a batch. */
const requestsOf = (spec: ActionSpec, values: Values): readonly OperationRequest[] => {
  const made = spec.operation(values);
  return Array.isArray(made) ? made : [made as OperationRequest];
};
const progressOf = (spec: ActionSpec, values: Values): Progress => ({
  progress: spec.progress(values),
  done: spec.done(values),
  ...(spec.onConfirmed ? { onConfirmed: () => spec.onConfirmed?.(values) } : {}),
});

/**
 * Prepares every request of a spec (`POST /v1/operations`) and answers their operations under review; when one fails,
 * the ones prepared are closed and it throws, so nothing half-prepared stays open.
 */
function usePrepareSpec() {
  const prepare = usePrepareOperation();
  return useCallback(
    async (spec: ActionSpec, values: Values) => {
      const prepared: Operation[] = [];
      try {
        for (const request of requestsOf(spec, values)) prepared.push(await prepare(request));
        return prepared;
      } catch (cause) {
        for (const operation of prepared) void abandonOperation(operation.id);
        throw cause;
      }
    },
    [prepare],
  );
}

/**
 * Sends a spec at once, for the places that do when "Review before sending" is off: each request is prepared, and
 * confirmed and signed only when its review asks the user nothing (no acknowledgement) and nothing stops it.
 * Otherwise nothing is signed and the toast says it needs a review. Answers the first operation's id, or null.
 */
export function useSendSpec() {
  const prepareSpec = usePrepareSpec();
  const preferences = usePreferences();
  const confirm = useConfirmOperation();
  return async (spec: ActionSpec, values: Values = spec.initial ?? {}) => {
    // Fail closed at the last step too: a blocked action is never sent, whichever button reached here.
    const words = progressOf(spec, values);
    const blocked = spec.blocked?.(values);
    if (blocked) {
      notices.actionFailed(`${words.progress} did not start`, blocked);
      return null;
    }
    let prepared: Operation[];
    try {
      prepared = await prepareSpec(spec, values);
    } catch (cause) {
      const reason =
        cause instanceof ApiError ? (cause.reason ?? 'The API did not take it') : 'It could not be prepared';
      notices.actionFailed(`${words.progress} did not start`, `${reason}. Nothing was sent.`);
      return null;
    }
    const stops = (review: OperationReview) => reviewProblem(review) ?? limitProblem(review, preferences.maxGasUsd);
    const asks = prepared.find(
      (operation) => !operation.review || stops(operation.review) || operation.review.acknowledgements.length,
    );
    if (asks) {
      for (const operation of prepared) void abandonOperation(operation.id);
      const why = asks.review ? (stops(asks.review) ?? 'It asks you to acknowledge something') : 'No review';
      notices.actionFailed(`${words.progress} needs your review`, `${why}. Nothing was sent.`);
      return null;
    }
    let first: string | null = null;
    for (const [index, operation] of prepared.entries()) {
      const id = await confirm(operation, [], words);
      if (id === null) {
        // The rest are not signed: their reviews are closed; the ones already sent are followed by the watcher.
        for (const rest of prepared.slice(index + 1)) void abandonOperation(rest.id);
        break;
      }
      first ??= id;
    }
    return first;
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
  const [submission, setSubmission] = useState<Submission | null>(null);
  const sent = submission?.ids ?? [];
  const [sending, setSending] = useState(false);
  const operations = useOperations(sent);
  const operation = operations.length === 1 ? operations[0]?.data : undefined;
  const prepareSpec = usePrepareSpec();
  const confirmOperation = useConfirmOperation();
  const preferences = usePreferences();
  // The operations the API built for this action, under review until the user confirms them once.
  const [reviewed, setReviewed] = useState<Operation[] | null>(null);
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const [prepareError, setPrepareError] = useState<string | null>(null);
  // A review left open when the dialog closes is closed with it: nothing of it was signed.
  const open = useRef<Operation[] | null>(null);
  open.current = sent.length === 0 ? reviewed : null;
  useEffect(() => () => open.current?.forEach((item) => void abandonOperation(item.id)), []);
  const phase = sending
    ? 'Sending'
    : sent.length === 0
      ? reviewed
        ? 'review'
        : 'edit'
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

  const reviewProblems =
    reviewed?.map((item) =>
      item.review ? (reviewProblem(item.review) ?? limitProblem(item.review, preferences.maxGasUsd)) : 'No review',
    ) ?? [];
  const asked =
    reviewed?.flatMap((item) => item.review?.acknowledgements.map((ack) => `${item.id}/${ack.id}`) ?? []) ?? [];
  const confirmable =
    reviewed !== null &&
    reviewProblems.every((problem) => problem === null) &&
    asked.every((key) => acknowledged.has(key));

  /** The first press: the API builds and reviews the action; nothing is signable yet. */
  const prepare = async () => {
    setSending(true);
    setPrepareError(null);
    try {
      setReviewed(await prepareSpec(spec, values));
      setAcknowledged(new Set());
    } catch (cause) {
      setPrepareError(
        cause instanceof ApiError ? (cause.reason ?? errorCase(cause).message) : 'It could not be prepared',
      );
    } finally {
      setSending(false);
    }
  };
  /** The one confirmation: each reviewed operation confirmed with its acknowledgements and signed, in order. */
  const confirm = async () => {
    if (!reviewed || !confirmable) return;
    setSending(true);
    const ids: string[] = [];
    let failedToStart = false;
    for (const [index, item] of reviewed.entries()) {
      const ticks = (item.review?.acknowledgements ?? []).map((ack) => ack.id);
      const id = await confirmOperation(item, ticks, progressOf(spec, values));
      if (id === null) {
        // The rest are not signed: their reviews are closed, and the ones already sent are followed.
        failedToStart = true;
        for (const rest of reviewed.slice(index + 1)) void abandonOperation(rest.id);
        break;
      }
      ids.push(id);
    }
    setSending(false);
    // Nothing went: the reviews are closed (the toast says why), so the action is edited again.
    if (ids.length === 0) setReviewed(null);
    else setSubmission({ ids, failedToStart });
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
        {step === 'review' && reviewed
          ? reviewed.map((item, index) =>
              item.review ? (
                <ReviewPanel
                  key={item.id}
                  review={item.review}
                  asOf={item.review.builtAt}
                  problem={reviewProblems[index] ?? null}
                  acknowledged={
                    new Set(
                      [...acknowledged]
                        .filter((key) => key.startsWith(`${item.id}/`))
                        .map((key) => key.slice(item.id.length + 1)),
                    )
                  }
                  onAcknowledge={(ack, ticked) =>
                    setAcknowledged((before) => {
                      const next = new Set(before);
                      if (ticked) next.add(`${item.id}/${ack}`);
                      else next.delete(`${item.id}/${ack}`);
                      return next;
                    })
                  }
                />
              ) : null,
            )
          : null}
      </div>
      <footer className="flex shrink-0 flex-col gap-2.5 border-line border-t p-4">
        {prepareError ? (
          <p role="alert" className="text-center text-meta text-neg">
            {prepareError}. Nothing was sent.
          </p>
        ) : null}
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
          <Button
            variant="commit"
            size="full"
            disabled={step === 'review' ? !confirmable || busy : !valid || busy}
            onClick={() => void (step === 'review' ? confirm() : prepare())}
          >
            {/* While it is on its way the button turns, so the wait reads as work, not as a stuck button. */}
            {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : null}
            {busy ? spec.progress(values) : step === 'review' ? 'Confirm and sign' : spec.commit(values)}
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
