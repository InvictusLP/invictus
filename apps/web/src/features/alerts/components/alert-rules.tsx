'use client';

import type { AlertRule } from '@invictus/contracts';
import { Trash2 } from 'lucide-react';
import { ApiError } from '@/api';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { notices } from '@/components/ui/toast';
import { ViewState } from '@/features/portfolio/components/view-state';
import { PageBody } from '@/features/shell/components/frame';
import { useAlertRules, useRuleChanges } from '../hooks/use-alert-rules';
import { ACCOUNT_KINDS, channelsText, conditionText, KIND_LABEL, subjectText } from '../model/rules';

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

  return (
    <PageBody className="items-center p-4 lg:p-6">
      <main className="flex w-full max-w-3xl flex-col gap-6">
        <header className="flex flex-col gap-1">
          <h1 className="font-semibold text-pair text-white">Alerts</h1>
          <p className="text-fg-soft">Rules that tell you when something needs you. Each says where it is delivered.</p>
        </header>
        <ViewState
          query={rules}
          name="The alert rules could not be loaded"
          isEmpty={() => false}
          empty={null}
          skeleton="dashboard"
        >
          {({ rules: list }) => (
            <>
              {list.length === 0 ? <p className="text-fg-soft">You have no alert rules yet.</p> : null}
              <ul className="flex flex-col gap-2">
                {list.map((rule) => {
                  const condition = conditionText(rule.condition);
                  return (
                    <li
                      key={rule.id}
                      className="flex items-center gap-3 rounded-control bg-surface px-3 py-2.5 inset-ring inset-ring-line"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium text-white">{KIND_LABEL[rule.kind]}</span>
                        <span className="truncate text-fg-soft text-meta">
                          {[subjectText(rule.subject), condition, channelsText(rule.delivery)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <Switch
                        aria-label={`${KIND_LABEL[rule.kind]} on`}
                        checked={rule.enabled}
                        disabled={busy}
                        onCheckedChange={(enabled) =>
                          switchOn.mutate(
                            { rule, enabled },
                            { onError: (error) => failed(error, 'The rule was not changed') },
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${KIND_LABEL[rule.kind]}`}
                        disabled={busy}
                        onClick={() =>
                          remove.mutate(rule, { onError: (error) => failed(error, 'The rule was not deleted') })
                        }
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <section aria-label="Add an account alert" className="flex flex-col gap-2">
                <h2 className="font-medium text-white">Add an account alert</h2>
                <div className="flex flex-wrap gap-2">
                  {ACCOUNT_KINDS.filter((kind) => !held.has(kind)).map((kind) => (
                    <Button
                      key={kind}
                      variant="chip"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        create.mutate(
                          { kind, subject: null, condition: {}, delivery: DELIVERY },
                          { onError: (error) => failed(error, 'The rule was not added') },
                        )
                      }
                    >
                      {KIND_LABEL[kind]}
                    </Button>
                  ))}
                </div>
              </section>
            </>
          )}
        </ViewState>
      </main>
    </PageBody>
  );
}
