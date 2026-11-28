import type { SettingChange, SettingRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { diff } from './diff.ts';
import { registry } from './settings.ts';
import type { StepUpGate } from './step-up.ts';

export type ConfigurationStore = {
  readonly list: () => Promise<SettingRow[]>;
  readonly history: (key: string, limit: number) => Promise<SettingChange[]>;
  readonly at: (key: string, revision: bigint) => Promise<{ value: unknown } | null>;
  readonly change: (
    actor: { actorId: string; ip: string },
    change: { key: string; value: unknown; expected: bigint; reason: string; rollbackOf?: bigint },
  ) => Promise<bigint>;
};

const HISTORY_LIMIT = 50;
const key = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
const revision = z.coerce.bigint().min(0n);
const keyParam = z.object({ key }).strict();
const check = z.object({ value: z.unknown() }).strict();
const edit = z.object({ value: z.unknown(), revision, reason: z.string().trim().min(1).max(500) }).strict();
const rollback = z
  .object({ toRevision: revision.min(1n), revision, reason: z.string().trim().min(1).max(500) })
  .strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409 | 422, title: string, extra: object = {}) =>
  reply
    .code(status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title, status, ...extra });

const refused = (reply: FastifyReply, error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
  if (code === 'stale') return problem(reply, 409, 'The setting changed meanwhile; read it again');
  throw error;
};

/** Configuration: every setting listed, the ones with a registered schema checked, previewed, changed and rolled back. */
export function registerConfiguration(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: ConfigurationStore },
): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest) => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });
  const current = async (name: string) => {
    const row = (await store.list()).find((entry) => entry.key === name);
    return { value: row ? row.value : registry[name]?.fallback, revision: row ? row.revision : 0n };
  };
  const issuesOf = (name: string, value: unknown) => {
    const parsed = registry[name]?.schema.safeParse(value);
    return parsed && !parsed.success
      ? parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))
      : [];
  };

  app.get('/settings', async () => {
    const rows = await store.list();
    const stored = new Map(rows.map((row) => [row.key, row]));
    const keys = [...new Set([...stored.keys(), ...Object.keys(registry)])].sort();
    return {
      items: keys.map((name) => {
        const row = stored.get(name);
        return {
          key: name,
          value: row ? row.value : registry[name]?.fallback,
          revision: String(row?.revision ?? 0n),
          editable: name in registry,
        };
      }),
    };
  });

  app.get('/settings/:key/history', async (request, reply) => {
    const params = keyParam.safeParse(request.params);
    if (!params.success) return problem(reply, 400, 'Bad request');
    const items = await store.history(params.data.key, HISTORY_LIMIT);
    return {
      items: items.map((entry) => ({
        revision: String(entry.revision),
        value: entry.value,
        changedBy: entry.changedBy,
        changedAt: entry.changedAt.toISOString(),
        reason: entry.reason,
        rollbackOf: entry.rollbackOf === null ? null : String(entry.rollbackOf),
      })),
    };
  });

  // The preview: whether the value passes its schema, and what it would change. Nothing is written.
  app.post('/settings/:key/check', async (request, reply) => {
    const params = keyParam.safeParse(request.params);
    const body = check.safeParse(request.body);
    if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
    if (!(params.data.key in registry)) return problem(reply, 422, 'This setting has no registered schema');
    const issues = issuesOf(params.data.key, body.data.value);
    const before = await current(params.data.key);
    return {
      valid: issues.length === 0,
      issues,
      changes: diff(before.value, body.data.value),
      revision: String(before.revision),
    };
  });

  app.put('/settings/:key', { preHandler: gate.require('setting.change') }, async (request, reply) => {
    const params = keyParam.safeParse(request.params);
    const body = edit.safeParse(request.body);
    if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
    const name = params.data.key;
    if (!(name in registry)) return problem(reply, 422, 'This setting has no registered schema');
    const issues = issuesOf(name, body.data.value);
    if (issues.length > 0) return problem(reply, 422, 'The value does not pass its schema', { issues });
    try {
      const next = await store.change(actorOf(request), {
        key: name,
        value: body.data.value,
        expected: body.data.revision,
        reason: body.data.reason,
      });
      return { revision: String(next) };
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/settings/:key/rollback', { preHandler: gate.require('setting.rollback') }, async (request, reply) => {
    const params = keyParam.safeParse(request.params);
    const body = rollback.safeParse(request.body);
    if (!params.success || !body.success) return problem(reply, 400, 'Bad request');
    const name = params.data.key;
    if (!(name in registry)) return problem(reply, 422, 'This setting has no registered schema');
    const past = await store.at(name, body.data.toRevision);
    if (!past) return problem(reply, 404, 'No such revision');
    // A value that was valid then may not pass today's schema; it is refused, not applied.
    const issues = issuesOf(name, past.value);
    if (issues.length > 0) return problem(reply, 422, 'That value no longer passes the schema', { issues });
    try {
      const next = await store.change(actorOf(request), {
        key: name,
        value: past.value,
        expected: body.data.revision,
        reason: body.data.reason,
        rollbackOf: body.data.toRevision,
      });
      return { revision: String(next) };
    } catch (error) {
      return refused(reply, error);
    }
  });
}
