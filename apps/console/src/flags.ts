import { POOL_ACTIONS } from '@invictus/contracts';
import type { DeploymentFlag } from '@invictus/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { StepUpGate } from './step-up.ts';

export type FlagsStore = {
  readonly list: () => Promise<DeploymentFlag[]>;
  readonly set: (
    actor: { actorId: string; ip: string },
    flag: { deploymentId: number; action: string; enabled: boolean; cycleRef?: string },
  ) => Promise<void>;
  readonly stopAll: (actor: { actorId: string; ip: string }) => Promise<number>;
};

const target = z.object({ deploymentId: z.coerce.number().int().min(1), action: z.enum(POOL_ACTIONS) }).strict();
const body = z
  .object({ enabled: z.boolean(), cycleRef: z.string().trim().min(1).max(200).optional() })
  .strict()
  // Turning an action on names the recorded cycle that proves it; there is nothing to prove for turning one off.
  .refine((value) => !value.enabled || value.cycleRef !== undefined, { message: 'cycleRef is required to turn on' });

const problem = (reply: FastifyReply, status: 400 | 403 | 404, title: string) =>
  reply.code(status).type('application/problem+json').send({ type: 'about:blank', title, status });

const refused = (reply: FastifyReply, error: unknown) => {
  const code = (error as { code?: string }).code;
  if (code === '42501') return problem(reply, 403, 'Your role does not allow this');
  if (code === '23503') return problem(reply, 404, 'No such deployment');
  throw error;
};

/** Feature flags: which action is offered on which deployment, and the emergency stop. An action with no flag is off. */
export function registerFlags(app: FastifyInstance, gate: StepUpGate, deps: { readonly store: FlagsStore }): void {
  const { store } = deps;
  const actorOf = (request: FastifyRequest) => ({ actorId: request.maintainer?.id ?? '', ip: request.ip });

  app.get('/flags', async () => {
    const rows = await store.list();
    const deployments = new Map<
      number,
      { deploymentId: number; slug: string; chainNo: number; flags: Map<string, DeploymentFlag> }
    >();
    for (const row of rows) {
      const entry = deployments.get(row.deploymentId) ?? {
        deploymentId: row.deploymentId,
        slug: row.slug,
        chainNo: row.chainNo,
        flags: new Map<string, DeploymentFlag>(),
      };
      if (row.action !== null) entry.flags.set(row.action, row);
      deployments.set(row.deploymentId, entry);
    }
    return {
      items: [...deployments.values()].map((entry) => ({
        deploymentId: entry.deploymentId,
        slug: entry.slug,
        chainNo: entry.chainNo,
        actions: POOL_ACTIONS.map((action) => {
          const flag = entry.flags.get(action);
          return {
            action,
            enabled: flag?.enabled ?? false,
            cycleRef: flag?.cycleRef ?? null,
            setAt: flag?.setAt?.toISOString() ?? null,
          };
        }),
      })),
    };
  });

  app.put('/flags/:deploymentId/:action', { preHandler: gate.require('flag.set') }, async (request, reply) => {
    const params = target.safeParse(request.params);
    const change = body.safeParse(request.body);
    if (!params.success || !change.success) return problem(reply, 400, 'Bad request');
    try {
      await store.set(actorOf(request), {
        ...params.data,
        enabled: change.data.enabled,
        ...(change.data.cycleRef === undefined ? {} : { cycleRef: change.data.cycleRef }),
      });
      return reply.code(204).send();
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post('/flags/stop', { preHandler: gate.require('flag.stop') }, async (request, reply) => {
    try {
      return { stopped: await store.stopAll(actorOf(request)) };
    } catch (error) {
      return refused(reply, error);
    }
  });
}
