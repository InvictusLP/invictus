// `GET` and `POST /v1/me/alerts`, `PATCH` and `DELETE /v1/me/alerts/{id}`: the alert rules. They live in the mock's
// memory, so a change is in the next read; a change on an old revision is refused with 409 `stale_revision`, a rule
// that is not there is 404, and a kind given a condition it does not take is 400, as the API answers.
import {
  type AlertRule,
  alertRuleInputSchema,
  alertRulePageSchema,
  alertRuleQuerySchema,
  alertRuleSchema,
  alertRuleUpdateSchema,
} from '@invictus/contracts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const DELIVERY: AlertRule['delivery'] = { channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'off' };

/** The condition fields each kind takes, as the API checks them; a kind the mock does not know is refused. */
const NEEDS: Readonly<Record<string, readonly string[]>> = {
  'out-of-range': [],
  'back-in-range': [],
  'fees-ready': [],
  'closed-elsewhere': [],
  'near-edge': ['thresholdPercent'],
  'value-moved': ['thresholdPercent', 'windowSeconds'],
  'price-level': ['levelUsd', 'direction'],
  'price-move': ['thresholdPercent', 'windowSeconds'],
  'pool-metric': ['metric', 'thresholdPercent', 'windowSeconds'],
  'new-pool': [],
  'token-change': [],
  transaction: [],
  'funds-moved': [],
  'new-login': [],
  'key-export': [],
  'source-stale': [],
};

const seed = (): AlertRule[] => [
  {
    id: 'rule-login-0001',
    kind: 'new-login',
    subject: null,
    condition: {},
    delivery: DELIVERY,
    enabled: true,
    mutedUntil: null,
    lastFiredAt: null,
    revision: 0,
  },
  {
    id: 'rule-edge-0002',
    kind: 'near-edge',
    subject: { type: 'position', id: 'pos-0001' },
    condition: { thresholdPercent: '5' },
    delivery: { ...DELIVERY, channels: ['inbox', 'telegram'], cooldownSeconds: 3600 },
    enabled: false,
    mutedUntil: null,
    lastFiredAt: null,
    revision: 3,
  },
];

export function createAlerts(scenario: Scenario, start: number) {
  let rules: AlertRule[] | undefined;
  let made = 0;
  const all = () => (rules ??= scenario === 'empty' ? [] : seed());
  const unavailable = (): MockResponse | null => {
    if (scenario === 'error-500') return error(500, 'internal', 'The alert rules could not be read.');
    if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
    return null;
  };
  const needsOk = (kind: string, condition: object) => {
    const given = Object.entries(condition)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    const needs = NEEDS[kind] ?? [];
    return given.length === needs.length && needs.every((need) => given.includes(need));
  };
  return {
    list(query: URLSearchParams, now: number): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const parsed = alertRuleQuerySchema.safeParse(Object.fromEntries(query));
      if (!parsed.success) return error(400, 'bad_request', 'The query is not valid.');
      const about = parsed.data.subject;
      const rows = all().filter(
        (rule) => !about || (rule.subject && `${rule.subject.type}:${rule.subject.id}` === about),
      );
      const from = parsed.data.cursor ? Number(parsed.data.cursor) || 0 : 0;
      const page = rows.slice(from, from + parsed.data.limit);
      const more = from + parsed.data.limit < rows.length;
      return {
        status: 200,
        body: alertRulePageSchema.parse({
          rules: page,
          nextCursor: more ? String(from + parsed.data.limit) : null,
          asOf: now,
        }),
      };
    },
    create(body: unknown): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const input = alertRuleInputSchema.safeParse(body);
      if (!input.success) return error(400, 'bad_request', 'The rule is not valid.');
      if (!needsOk(input.data.kind, input.data.condition))
        return error(400, 'invalid_condition', 'The condition does not fit the kind.');
      made += 1;
      const rule = alertRuleSchema.parse({
        ...input.data,
        id: `rule-new-${String(start + made).padStart(8, '0')}`.slice(0, 32),
        enabled: true,
        mutedUntil: null,
        lastFiredAt: null,
        revision: 0,
      });
      all().push(rule);
      return { status: 201, body: rule };
    },
    change(id: string, body: unknown): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const change = alertRuleUpdateSchema.safeParse(body);
      if (!change.success) return error(400, 'bad_request', 'The change is not valid.');
      const list = all();
      const at = list.findIndex((rule) => rule.id === id);
      const current = list[at];
      if (!current) return error(404, 'not_found', 'Not found');
      if (current.revision !== change.data.revision)
        return error(409, 'stale_revision', 'The rule changed since it was read');
      if (change.data.condition && !needsOk(current.kind, change.data.condition))
        return error(400, 'invalid_condition', 'The condition does not fit the kind.');
      const { revision: _on, ...fields } = change.data;
      const next = alertRuleSchema.parse({
        ...current,
        ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
        revision: current.revision + 1,
      });
      list[at] = next;
      return { status: 200, body: next };
    },
    remove(id: string): MockResponse {
      const failed = unavailable();
      if (failed) return failed;
      const list = all();
      const at = list.findIndex((rule) => rule.id === id);
      if (at < 0) return error(404, 'not_found', 'Not found');
      list.splice(at, 1);
      return { status: 204, body: null };
    },
  };
}
