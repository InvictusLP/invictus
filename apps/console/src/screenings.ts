import type { ScreeningHit } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { solanaText } from './sanctions.ts';

export type ScreeningsStore = {
  readonly hits: (query: { limit: number; after: { checkedAt: Date; id: string } | null }) => Promise<ScreeningHit[]>;
};

const query = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().min(1).max(120).optional() })
  .strict();

const encode = (row: ScreeningHit) => Buffer.from(`${row.checkedAt.toISOString()}|${row.id}`).toString('base64url');
const decode = (cursor: string): { checkedAt: Date; id: string } | null => {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const checkedAt = new Date(at ?? '');
  return Number.isNaN(checkedAt.getTime()) || !z.uuid().safeParse(id).success ? null : { checkedAt, id: id as string };
};

/** The screenings that matched the sanctions list, newest first. Read-only; an address is shown as its chain writes it. */
export function registerScreenings(app: FastifyInstance, deps: { readonly store: ScreeningsStore }): void {
  app.get('/screenings', async (request, reply) => {
    const parsed = query.safeParse(request.query);
    const after = parsed.success && parsed.data.cursor ? decode(parsed.data.cursor) : null;
    if (!parsed.success || (parsed.data.cursor && !after)) {
      return reply
        .code(400)
        .type('application/problem+json')
        .send({ type: 'about:blank', title: 'Bad request', status: 400 });
    }
    const rows = await deps.store.hits({ limit: parsed.data.limit + 1, after });
    const page = rows.slice(0, parsed.data.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        vm: row.vm,
        address: row.vm === 'evm' ? `0x${row.address.toString('hex')}` : solanaText(row.address),
        purpose: row.purpose,
        checkedAt: row.checkedAt.toISOString(),
      })),
      nextCursor: rows.length > page.length && last ? encode(last) : null,
    };
  });
}
