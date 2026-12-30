'use client';

import type { AlertRule, Subject } from '@invictus/schemas';
import { Bell, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '@/api';
import { EmptyState } from '@/components/states/empty-state';
import { ErrorState } from '@/components/states/error-state';
import { StaleBar } from '@/components/states/stale-notice.tsx';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { useReturnFocus } from '@/hooks';
import { preloadSignIn, useAuth } from '@/providers/auth';
import { useAlertRules, useRuleChanges } from '../hooks/use-alert-rules';
import {
  BLANK,
  channelsText,
  conditionOf,
  conditionText,
  FIELDS,
  type Form,
  KIND_LABEL,
  SUBJECT_KINDS,
} from '../model/rules';

const DELIVERY: AlertRule['delivery'] = { channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'off' };
const WINDOWS = [
  { value: '300', label: '5 min' },
  { value: '3600', label: '1 h' },
  { value: '86400', label: '1 d' },
] as const;
const METRICS = [
  { value: 'fee-apr', label: 'Fee APR' },
  { value: 'tvl', label: 'TVL' },
  { value: 'volume', label: 'Volume' },
  { value: 'liquidity', label: 'Liquidity' },
] as const;
const DIRECTIONS = [
  { value: 'up', label: 'Above' },
  { value: 'down', label: 'Below' },
  { value: 'either', label: 'Either' },
] as const;

const problem = (error: unknown, what: string): string =>
  error instanceof ApiError && error.status === 409 ? 'The rule changed meanwhile. It is shown as it is now.' : what;

/**
 * A bell that opens the alert rules of one position or pool: the ones it has, each with its switch and a way to
 * delete it, and the kinds to add, with the fields a kind needs. The rules are the account's, read once for the whole
 * app and kept by the API; this only adds, switches and removes them.
 */
export function SubjectAlerts({ type, id, name }: { type: keyof typeof SUBJECT_KINDS; id: string; name: string }) {
  const subject: Subject = { type, id };
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  useReturnFocus(open);
  const rules = useAlertRules(open);
  const { create, switchOn, remove } = useRuleChanges();
  const [kind, setKind] = useState<AlertRule['kind'] | null>(null);
  const [form, setForm] = useState<Form>(BLANK);
  const mine = (rules.data?.rules ?? []).filter(
    (rule) => rule.subject?.type === subject.type && rule.subject.id === subject.id,
  );
  const busy = create.isPending || switchOn.isPending || remove.isPending;
  const needs = kind ? (FIELDS[kind] ?? {}) : {};
  const condition = kind ? conditionOf(kind, form) : null;
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((before) => ({ ...before, [key]: value }));
  const fail = (error: unknown, what: string) => notices.accountFailed(problem(error, what));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip content="Alerts">
        <Button variant="icon" size="icon" aria-label={`Alerts, ${name}`} onClick={() => setOpen(true)}>
          <Bell aria-hidden />
        </Button>
      </Tooltip>
      <DialogContent title="Alerts" description={`The alert rules of ${name}.`} className="h-auto max-w-md">
        {auth.status === 'signed-out' ? (
          <EmptyState
            icon={Bell}
            action={
              <Button
                variant="quiet"
                size="lg"
                onFocus={preloadSignIn}
                onPointerEnter={preloadSignIn}
                onClick={() => {
                  // The vendor's own dialog opens outside this one, which must let go of the focus first.
                  setOpen(false);
                  requestAnimationFrame(auth.signIn);
                }}
              >
                Sign in
              </Button>
            }
          >
            Your alerts
          </EmptyState>
        ) : rules.isError && !rules.data ? (
          <ErrorState title="Alerts could not be loaded" error={rules.error} onRetry={() => void rules.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 p-5">
            <p className="truncate text-fg-soft">{name}</p>
            {rules.isError ? (
              <div className="-mx-3 sm:mx-0">
                <StaleBar error={rules.error} at={rules.dataUpdatedAt} onRetry={() => void rules.refetch()} />
              </div>
            ) : null}
            <ul className="flex flex-col gap-2">
              {mine.map((rule) => (
                <li
                  key={rule.id}
                  className="flex items-center gap-3 rounded-control bg-surface px-3 py-2 inset-ring inset-ring-line"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-white">{KIND_LABEL[rule.kind]}</span>
                    <span className="truncate text-fg-soft text-meta">
                      {[conditionText(rule.condition), channelsText(rule.delivery)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <Switch
                    aria-label={`${KIND_LABEL[rule.kind]} on`}
                    checked={rule.enabled}
                    disabled={busy}
                    onCheckedChange={(enabled) =>
                      switchOn.mutate(
                        { rule, enabled },
                        { onError: (error) => fail(error, 'The rule was not changed') },
                      )
                    }
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${KIND_LABEL[rule.kind]}`}
                    disabled={busy}
                    onClick={() => remove.mutate(rule, { onError: (error) => fail(error, 'The rule was not deleted') })}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
            <section aria-label="Add an alert" className="flex flex-col gap-3">
              <h2 className="font-medium text-white">Add an alert</h2>
              <div className="flex flex-wrap gap-2">
                {SUBJECT_KINDS[type].map((each) => (
                  <Button
                    key={each}
                    variant="chip"
                    size="sm"
                    aria-pressed={kind === each}
                    onClick={() => setKind(each)}
                  >
                    {KIND_LABEL[each]}
                  </Button>
                ))}
              </div>
              {kind ? (
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!condition) return;
                    create.mutate(
                      { kind, subject, condition, delivery: DELIVERY },
                      {
                        onSuccess: () => {
                          setKind(null);
                          setForm(BLANK);
                        },
                        onError: (error) => fail(error, 'The rule was not added'),
                      },
                    );
                  }}
                >
                  {needs.metric ? (
                    <Segmented
                      aria-label="Figure"
                      options={METRICS}
                      value={form.metric}
                      onValueChange={(value) => set('metric', value)}
                    />
                  ) : null}
                  {needs.direction ? (
                    <Segmented
                      aria-label="Direction"
                      options={DIRECTIONS}
                      value={form.direction}
                      onValueChange={(value) => set('direction', value)}
                    />
                  ) : null}
                  {needs.levelUsd ? (
                    <Input
                      aria-label="Price in US dollars"
                      inputMode="decimal"
                      placeholder="Price in US dollars"
                      value={form.levelUsd}
                      onChange={(event) => set('levelUsd', event.target.value)}
                    />
                  ) : null}
                  {needs.thresholdPercent ? (
                    <Input
                      aria-label="Percent"
                      inputMode="decimal"
                      placeholder="Percent"
                      value={form.thresholdPercent}
                      onChange={(event) => set('thresholdPercent', event.target.value)}
                    />
                  ) : null}
                  {needs.windowSeconds ? (
                    <Segmented
                      aria-label="Window"
                      options={WINDOWS}
                      value={String(form.windowSeconds)}
                      onValueChange={(value) => set('windowSeconds', Number(value) as Form['windowSeconds'])}
                    />
                  ) : null}
                  <Button type="submit" variant="commit" disabled={busy || condition === null}>
                    Add alert
                  </Button>
                </form>
              ) : null}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
