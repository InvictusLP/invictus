import type { AuditFilter, AuditRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

export type AuditStore = {
  readonly read: (viewerId: string, filter: AuditFilter) => Promise<AuditRow[]>;
  readonly verify: (viewerId: string, last: number) => Promise<{ checked: number; firstBad: bigint | null }>;
  readonly recordExport: (actor: { actorId: string; ip: string }, count: number) => Promise<void>;
};

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_MS = 7 * DAY_MS;
const MAX_WINDOW_MS = 31 * DAY_MS;
const PAGE = 200;
const EXPORT_ROWS = 10_000;
const EXPORT_PAGE = 1000;
const VERIFY_DEFAULT = 10_000;
const VERIFY_MAX = 100_000;

const filter = z
  .object({
    actorId: z.uuid().optional(),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9_.-]{0,63}$/)
      .optional(),
    subject: z.string().min(1).max(128).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
  })
  .strict();
const page = filter
  .extend({ limit: z.coerce.number().int().min(1).max(PAGE).default(50), cursor: z.string().max(200).optional() })
  .strict();
const verify = z.object({ last: z.coerce.number().int().min(1).max(VERIFY_MAX).default(VERIFY_DEFAULT) }).strict();

const problem = (reply: FastifyReply, status: 400 | 403, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

const refused = (reply: FastifyReply, error: unknown) => {
  if ((error as { code?: string }).code === '42501') return problem(reply, 403, 'Your role does not allow this');
  throw error;
};

/** A cell a spreadsheet would run as a formula is kept text by a leading quote; quotes, commas and breaks are escaped. */
export const csvCell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

const toCsv = (rows: readonly AuditRow[]) =>
  [
    'id,occurred_at,actor_kind,actor_id,action,subject,details',
    ...rows.map((row) =>
      [String(row.id), row.occurredAt.toISOString(), row.actorKind, row.actorId, row.action, row.subject, row.details]
        .map(csvCell)
        .join(','),
    ),
  ].join('\n');

/** The audit log: a filtered, paged reader, a check of the hash chain, and a bounded export that is itself recorded. */
export function registerAuditLog(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: AuditStore; readonly now: () => Date },
): void {
  const { store, now } = deps;
  const viewer = (request: FastifyRequest) => request.maintainer?.id ?? '';
  /** The window asked for, ending now by default and never wider than 31 days: it is what bounds the read. */
  const window = (query: { from?: string | undefined; to?: string | undefined }) => {
    const to = query.to ? new Date(query.to) : now();
    const from = query.from ? new Date(query.from) : new Date(to.getTime() - DEFAULT_WINDOW_MS);
    return from < to && to.getTime() - from.getTime() <= MAX_WINDOW_MS ? { from, to } : null;
  };
  const filterOf = (query: z.infer<typeof filter>, span: { from: Date; to: Date }) => ({
    ...span,
    ...(query.actorId ? { actorId: query.actorId } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(query.subject ? { subject: query.subject } : {}),
  });

  app.get('/audit', async (request, reply) => {
    const query = page.safeParse(request.query);
    const span = query.success ? window(query.data) : null;
    if (!query.success || !span) return problem(reply, 400, 'Bad request');
    let after: AuditFilter['after'];
    if (query.data.cursor) {
      try {
        const cursor = z
          .object({ t: z.iso.datetime(), id: z.string().regex(/^\d{1,19}$/) })
          .parse(JSON.parse(Buffer.from(query.data.cursor, 'base64url').toString()));
        after = { occurredAt: new Date(cursor.t), id: BigInt(cursor.id) };
      } catch {
        return problem(reply, 400, 'Bad request');
      }
    }
    try {
      const rows = await store.read(viewer(request), {
        ...filterOf(query.data, span),
        ...(after ? { after } : {}),
        limit: query.data.limit,
      });
      const last = rows.at(-1);
      return {
        items: rows.map((row) => ({
          id: String(row.id),
          occurredAt: row.occurredAt.toISOString(),
          actorKind: row.actorKind,
          actorId: row.actorId,
          action: row.action,
          subject: row.subject,
          details: row.details,
        })),
        next:
          rows.length === query.data.limit && last
            ? Buffer.from(JSON.stringify({ t: last.occurredAt.toISOString(), id: String(last.id) })).toString(
                'base64url',
              )
            : null,
      };
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.get('/audit/verify', async (request, reply) => {
    const query = verify.safeParse(request.query);
    if (!query.success) return problem(reply, 400, 'Bad request');
    try {
      const result = await store.verify(viewer(request), query.data.last);
      return {
        checked: result.checked,
        intact: result.firstBad === null,
        firstBad: result.firstBad === null ? null : String(result.firstBad),
      };
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/audit/export', { preHandler: gate.require('audit.export') }, async (request, reply) => {
    const query = filter.safeParse(request.body);
    const span = query.success ? window(query.data) : null;
    if (!query.success || !span) return problem(reply, 400, 'Bad request');
    try {
      const rows: AuditRow[] = [];
      let after: AuditFilter['after'];
      while (rows.length < EXPORT_ROWS) {
        const batch = await store.read(viewer(request), {
          ...filterOf(query.data, span),
          ...(after ? { after } : {}),
          limit: Math.min(EXPORT_PAGE, EXPORT_ROWS - rows.length),
        });
        rows.push(...batch);
        const last = batch.at(-1);
        if (batch.length < EXPORT_PAGE || !last) break;
        after = { occurredAt: last.occurredAt, id: last.id };
      }
      await store.recordExport({ actorId: viewer(request), ip: request.ip }, rows.length);
      return reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="audit.csv"')
        .send(toCsv(rows));
    } catch (error) {
      return refused(reply, error);
    }
  });
}
