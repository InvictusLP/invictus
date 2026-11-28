import type { BannerLevel, BannerRow } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the banners module needs from the database; the role is checked there and the audit record written there. */
export type BannersStore = {
  readonly list: (now: Date, limit: number) => Promise<BannerRow[]>;
  readonly create: (actor: Actor, banner: Omit<BannerRow, 'id'>) => Promise<string>;
  readonly end: (actor: Actor, id: string, now: Date) => Promise<void>;
};

const LIST_LIMIT = 50;
const MAX_AHEAD_DAYS = 90;
const when = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const link = z
  .object({
    label: z.string().trim().min(1).max(40),
    url: z
      .string()
      .max(500)
      .regex(/^(https:\/\/[^\s]+|\/(?!\/)[^\s]*)$/),
  })
  .strict();
const create = z
  .object({
    level: z.enum(['info', 'warning', 'critical']),
    message: z.string().trim().min(1).max(280),
    link: link.nullable().default(null),
    startsAt: when.optional(),
    endsAt: when.nullable().default(null),
  })
  .strict();
const target = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) }).strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * The banners every page shows while one is in force: schedule one, end one early. A critical banner (a maintenance
 * notice) is for an admin and the others for an operator, checked in the database; each change is behind a step-up
 * and audited. Banners are never deleted, only ended.
 */
export function registerBanners(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: BannersStore; readonly now: () => Date },
): void {
  const { store, now } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/banners', async () => ({
    items: (await store.list(now(), LIST_LIMIT)).map((row) => ({
      id: row.id,
      level: row.level satisfies BannerLevel,
      message: row.message,
      link: row.link,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt?.toISOString() ?? null,
    })),
  }));

  app.post('/banners', { preHandler: gate.require('banner.create') }, async (request, reply) => {
    const body = create.safeParse(request.body);
    if (!body.success) return problem(reply, 400, 'Bad request');
    const at = now();
    const startsAt = body.data.startsAt ?? at;
    const { endsAt } = body.data;
    if (startsAt.getTime() > at.getTime() + MAX_AHEAD_DAYS * 86_400_000) return problem(reply, 400, 'Bad request');
    if (endsAt !== null && endsAt <= startsAt) return problem(reply, 400, 'Bad request');
    try {
      const id = await store.create(actorOf(request), {
        level: body.data.level,
        message: body.data.message,
        link: body.data.link,
        startsAt,
        endsAt,
      });
      return reply.code(201).send({ id });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return problem(reply, 403, 'Your role does not allow this');
      throw error;
    }
  });

  app.post('/banners/:id/end', { preHandler: gate.require('banner.end') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    if (!params.success) return problem(reply, 400, 'Bad request');
    try {
      await store.end(actorOf(request), params.data.id, now());
      return reply.code(204).send();
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
      if (code === 'not_found') return problem(reply, 404, 'No such banner');
      if (code === 'ended') return problem(reply, 409, 'That banner has ended already');
      throw error;
    }
  });
}
