import type { AnnouncementRow, Slide } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

type Actor = { actorId: string; ip: string };

/** What the announcements module needs from the database; the role is checked there and the audit record written there. */
export type AnnouncementsStore = {
  readonly list: (limit: number) => Promise<AnnouncementRow[]>;
  readonly create: (actor: Actor, draft: { releaseVersion: string; slides: Slide[] }) => Promise<string>;
  readonly setPublished: (actor: Actor, change: { id: string; published: boolean }) => Promise<void>;
};

const LIST_LIMIT = 100;
// Text is stored and shown as text. A link is an https URL or a path of the web origin, never a script or `//host`.
const link = z
  .object({
    label: z.string().trim().min(1).max(40),
    url: z
      .string()
      .max(500)
      .regex(/^(https:\/\/[^\s]+|\/(?!\/)[^\s]*)$/),
  })
  .strict();
const slide = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(2000),
    link: link.nullable().default(null),
  })
  .strict();
const draft = z
  .object({
    releaseVersion: z
      .string()
      .trim()
      .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
      .max(32),
    slides: z.array(slide).min(1).max(10),
  })
  .strict();
const target = z.object({ id: z.uuid() }).strict();

const problem = (reply: FastifyReply, status: 400 | 403 | 404 | 409, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

/**
 * "What's new" announcements: write a draft of up to ten text slides, publish it, withdraw it back to a draft. Each
 * change is behind a step-up and audited. Media is not accepted yet: its URL must be checked against the asset origin.
 */
export function registerAnnouncements(
  app: FastifyInstance,
  gate: StepUpGate,
  deps: { readonly store: AnnouncementsStore },
): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest): Actor => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/announcements', async () => ({
    items: (await store.list(LIST_LIMIT)).map((row) => ({
      id: row.id,
      publicId: row.publicId,
      releaseVersion: row.releaseVersion,
      publishedAt: row.publishedAt?.toISOString() ?? null,
      slides: row.slides,
    })),
  }));

  app.post('/announcements', { preHandler: gate.require('announcement.create') }, async (request, reply) => {
    const body = draft.safeParse(request.body);
    if (!body.success) return problem(reply, 400, 'Bad request');
    try {
      return reply.code(201).send({ id: await store.create(actorOf(request), body.data) });
    } catch (error) {
      if ((error as { code?: string }).code === '42501') return problem(reply, 403, 'Your role does not allow this');
      throw error;
    }
  });

  for (const [verb, published, action] of [
    ['publish', true, 'announcement.publish'],
    ['withdraw', false, 'announcement.withdraw'],
  ] as const) {
    app.post(`/announcements/:id/${verb}`, { preHandler: gate.require(action) }, async (request, reply) => {
      const params = target.safeParse(request.params);
      if (!params.success) return problem(reply, 400, 'Bad request');
      try {
        await store.setPublished(actorOf(request), { id: params.data.id, published });
        return reply.code(204).send();
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
        if (code === 'not_found') return problem(reply, 404, 'No such announcement');
        if (code === 'state')
          return problem(reply, 409, published ? 'It is published already, or has no slide' : 'It is not published');
        throw error;
      }
    });
  }
}
