'use client';

import type { AlertRule } from '@invictus/schemas';
import { Bell, Inbox, Plus, Send, Trash2 } from 'lucide-react';
import { ApiError } from '@/api';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { notices } from '@/components/ui/toast';
import { ViewState } from '@/features/portfolio/components/view-state';
import { PageBody } from '@/features/shell/components/frame';
import { cn } from '@/lib/cn';
import { useAlertRules, useRuleChanges } from '../hooks/use-alert-rules';
import { ACCOUNT_KINDS, channelsText, conditionText, KIND_LABEL, subjectText } from '../model/rules';
import { KIND } from './inbox-menu';

const DELIVERY: AlertRule['delivery'] = { channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'off' };

/** What a refused change tells the user: a rule changed meanwhile is the one case they can act on. */
const changeProblem = (error: unknown, what: string): string =>
  error instanceof ApiError && error.status === 409 ? 'The rule changed meanwhile. It is shown as it is now.' : what;

/**
 * The alert rules of the account: each with its switch and a way to delete it, and the account's own kinds to add. A
 * rule about a position, pool or token is made where that thing is shown; this page lists and tunes every rule.
 */
export function AlertRules() {
  const rules = useAlertRules();
  const { create, switchOn, remove } = useRuleChanges();
  const busy = create.isPending || switchOn.isPending || remove.isPending;
  const held = new Set(rules.data?.rules.filter((rule) => rule.subject === null).map((rule) => rule.kind));
  const failed = (error: unknown, what: string) => notices.accountFailed(changeProblem(error, what));

  const add = ACCOUNT_KINDS.filter((kind) => !held.has(kind)).map((kind) => (
    <Button
      key={kind}
      variant="chip"
      size="lg"
      aria-label={`Add ${KIND_LABEL[kind]}`}
      disabled={busy}
      onClick={() =>
        create.mutate(
          { kind, subject: null, condition: {}, delivery: DELIVERY },
          { onError: (error) => failed(error, 'The rule was not added') },
        )
      }
    >
      <Plus aria-hidden />
      {KIND_LABEL[kind]}
    </Button>
  ));

  return (
    <PageBody className="items-center p-4 lg:p-6">
      <main className="flex w-full max-w-3xl flex-1 flex-col gap-6">
        <h1 className="font-semibold text-pair text-white">Alerts</h1>
        <ViewState query={rules} view="alerts">
          {({ rules: list }) =>
            list.length === 0 ? (
              <EmptyState icon={Bell} action={<div className="flex flex-wrap justify-center gap-2">{add}</div>}>
                No alerts
              </EmptyState>
            ) : (
              <>
                <ul className="flex flex-col gap-2">
                  {list.map((rule) => (
                    <Rule
                      key={rule.id}
                      rule={rule}
                      busy={busy}
                      onSwitch={(enabled) =>
                        switchOn.mutate(
                          { rule, enabled },
                          { onError: (error) => failed(error, 'The rule was not changed') },
                        )
                      }
                      onDelete={() =>
                        remove.mutate(rule, { onError: (error) => failed(error, 'The rule was not deleted') })
                      }
                    />
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">{add}</div>
              </>
            )
          }
        </ViewState>
      </main>
    </PageBody>
  );
}

/** One rule: its icon, dim while it is off, what it watches, where it is delivered, its switch and its delete. */
function Rule({
  rule,
  busy,
  onSwitch,
  onDelete,
}: {
  rule: AlertRule;
  busy: boolean;
  onSwitch: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  const { Icon, tone } = KIND[rule.kind];
  const label = KIND_LABEL[rule.kind];
  const detail = [conditionText(rule.condition), rule.subject && subjectText(rule.subject)].filter(Boolean).join(' · ');
  return (
    <li className="flex min-h-14 items-center gap-3 rounded-control bg-surface px-3 py-2 inset-ring inset-ring-line">
      <Icon
        aria-hidden
        className={cn('size-4 shrink-0 transition-colors duration-200', rule.enabled ? tone : 'text-fg-faint')}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-white">{label}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-fg-soft text-meta">
          <span role="img" aria-label={channelsText(rule.delivery)} className="flex shrink-0 gap-1 text-fg-dim">
            {rule.delivery.channels.map((channel) => {
              const Channel = channel === 'inbox' ? Inbox : Send;
              return <Channel key={channel} aria-hidden className="size-3.5" />;
            })}
          </span>
          <span className="truncate">{detail}</span>
        </span>
      </span>
      <Switch aria-label={`${label} on`} checked={rule.enabled} disabled={busy} onCheckedChange={onSwitch} />
      <Button variant="ghost" size="icon" aria-label={`Delete ${label}`} disabled={busy} onClick={onDelete}>
        <Trash2 aria-hidden />
      </Button>
    </li>
  );
}
