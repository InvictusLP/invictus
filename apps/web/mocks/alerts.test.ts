import { alertRulePageSchema, alertRuleSchema, problemSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { BUILD_EPOCH } from './config.ts';
import { createMockRuntime } from './runtime.ts';

const start = (scenario = 'healthy') => createMockRuntime({ scenario, epoch: BUILD_EPOCH, frozen: true });
type Runtime = ReturnType<typeof start>;
const list = (runtime: Runtime) => alertRulePageSchema.parse(runtime.request('/v1/me/alerts').body).rules;
const send = (runtime: Runtime, path: string, method: string, body?: unknown) =>
  runtime.request(path, { method, body, idempotencyKey: 'k' });
const delivery = { channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'off' };

describe('the mock alert rules, as the API keeps them', () => {
  it('lists the rules, none in the empty scenario', () => {
    expect(list(start()).length).toBeGreaterThan(0);
    expect(list(start('empty'))).toEqual([]);
  });

  it('creates a rule that the next read lists, and refuses a condition the kind does not take', () => {
    const runtime = start();
    const made = send(runtime, '/v1/me/alerts', 'POST', { kind: 'key-export', subject: null, condition: {}, delivery });
    expect(made.status).toBe(201);
    const rule = alertRuleSchema.parse(made.body);
    expect(list(runtime).some((row) => row.id === rule.id)).toBe(true);
    const bad = send(runtime, '/v1/me/alerts', 'POST', {
      kind: 'key-export',
      subject: null,
      condition: { thresholdPercent: '5' },
      delivery,
    });
    expect([bad.status, problemSchema.safeParse(bad.body).success]).toEqual([400, true]);
  });

  it('changes a rule on its revision and refuses an old one with 409', () => {
    const runtime = start();
    const rule = list(runtime)[0];
    if (!rule) throw new Error('the mock has no rules');
    const path = `/v1/me/alerts/${rule.id}`;
    const changed = send(runtime, path, 'PATCH', { revision: rule.revision, enabled: !rule.enabled });
    expect(alertRuleSchema.parse(changed.body)).toMatchObject({ enabled: !rule.enabled, revision: rule.revision + 1 });
    const stale = send(runtime, path, 'PATCH', { revision: rule.revision, enabled: rule.enabled });
    expect([stale.status, (stale.body as { code: string }).code]).toEqual([409, 'stale_revision']);
  });

  it('deletes a rule, and a rule that is not there is 404', () => {
    const runtime = start();
    const rule = list(runtime)[0];
    if (!rule) throw new Error('the mock has no rules');
    expect(send(runtime, `/v1/me/alerts/${rule.id}`, 'DELETE').status).toBe(204);
    expect(list(runtime).some((row) => row.id === rule.id)).toBe(false);
    expect(send(runtime, `/v1/me/alerts/${rule.id}`, 'DELETE').status).toBe(404);
  });
});
