import type { CheckRow, MismatchRow } from '@invictus/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export type IntegrityStore = {
  readonly latest: () => Promise<CheckRow[]>;
  readonly mismatches: (checkId: number, limit: number) => Promise<MismatchRow[]>;
};

const MISMATCH_LIMIT = 200;
const params = z.object({ id: z.coerce.number().int().min(1) }).strict();

/**
 * What the contract checks found: the latest check per deployment and name, and the mismatches of one. Read-only; a
 * check that has not run has no row, so nothing is shown as clean that was not checked. Acknowledging and repairing
 * wait for their own tables and are not offered here.
 */
export function registerIntegrity(app: FastifyInstance, deps: { readonly store: IntegrityStore }): void {
  app.get('/integrity/checks', async () => ({
    items: (await deps.store.latest()).map((row) => ({
      id: row.id,
      chainNo: row.chainNo,
      deployment: row.deployment,
      name: row.name,
      atBlock: row.atBlock.toString(),
      checked: row.checked,
      mismatches: row.mismatches,
      checkedAt: row.checkedAt.toISOString(),
    })),
  }));

  app.get('/integrity/checks/:id/mismatches', async (request, reply) => {
    const parsed = params.safeParse(request.params);
    if (!parsed.success) {
      return reply
        .code(404)
        .type('application/problem+json')
        .send({ type: 'about:blank', title: 'No such check', status: 404 });
    }
    const rows = await deps.store.mismatches(parsed.data.id, MISMATCH_LIMIT + 1);
    return { items: rows.slice(0, MISMATCH_LIMIT), truncated: rows.length > MISMATCH_LIMIT };
  });
}
