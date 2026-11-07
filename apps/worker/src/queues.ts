import { JOBS, type JobDefinition } from '@invictus/contracts/internal';
import { DelayedError, type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { z } from 'zod';
import type { WorkerRole } from './env.ts';
import type { QueueRetention } from './settings.ts';

export type Payload<K extends WorkerRole> = z.infer<(typeof JOBS)[K]['payload']>;
type JobContext = Readonly<{ signal: AbortSignal; attempt: number }>;
/** A handler throws it when the job must wait for something outside it: the job runs again after `delayMs`, and no attempt is spent. */
export class DeferJob extends Error {
  readonly delayMs: number;
  constructor(delayMs: number, reason: string) {
    super(reason);
    this.name = 'DeferJob';
    this.delayMs = delayMs;
  }
}
export type Handlers = { [K in WorkerRole]?: (payload: Payload<K>, context: JobContext) => Promise<void> };

/** A job to add: its kind and the payload that kind takes. */
export type QueuedJob = { [K in WorkerRole]: Readonly<{ kind: K; payload: Payload<K> }> }[WorkerRole];

export type Queues = Readonly<{
  /** Adds the job under its derived id: the same payload twice is one job while the first is retained. */
  enqueue: <K extends WorkerRole>(kind: K, payload: Payload<K>) => Promise<void>;
  /**
   * `enqueue` for many jobs, one round trip to each kind's queue, in the order given. Every payload is checked before
   * any job is added. The caller bounds the batch.
   */
  enqueueMany: (jobs: readonly QueuedJob[]) => Promise<void>;
  /** Keeps one job of `kind` coming every `everyMs`; registering it again changes nothing, which is how a rebuilt queue gets it back. */
  schedule: <K extends WorkerRole>(kind: K, payload: Payload<K>, everyMs: number) => Promise<void>;
  /** Parks something that can never become a job (a poison outbox row) in the kind's dead-letter queue, under `id`. */
  park: (kind: WorkerRole, id: string, reason: string, payload: unknown) => Promise<void>;
  /** Starts a worker for each role; a role without a handler is a configuration error. */
  start: (roles: readonly WorkerRole[], handlers: Handlers) => void;
  close: () => Promise<void>;
}>;

export type QueueOptions = Readonly<{
  url: string;
  /** Every Redis key of the queues starts with it; the production value carries the environment name. */
  prefix: string;
  retention: () => QueueRetention;
  onError: (error: unknown, context: string) => void;
}>;

const kinds = Object.keys(JOBS) as WorkerRole[];
const REASON_MAX = 500;

/** BullMQ refuses ids that are integers or contain `:`; the prefix and the percent-encoding keep the id one-to-one. */
const queueJobId = (kind: WorkerRole, id: string) => `${kind}.${encodeURIComponent(id)}`;

/** Where a payload failed, never what it held: a payload is untrusted. */
export const describeFailure = (error: unknown): string => {
  const issues = (error as { issues?: readonly { path: PropertyKey[]; message: string }[] }).issues;
  const text = issues
    ? `invalid payload: ${issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ')}`
    : error instanceof Error
      ? error.message
      : 'failed';
  return text.slice(0, REASON_MAX);
};

export function createQueues(options: QueueOptions): Queues {
  const { url, prefix, retention, onError } = options;
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  const open = (name: string) => new Queue(name, { connection, prefix });
  const queues = new Map(kinds.map((kind) => [kind, open(JOBS[kind].queue)]));
  const dead = new Map(kinds.map((kind) => [kind, open(JOBS[kind].deadLetter)]));
  const workers: Worker[] = [];
  const queue = (kind: WorkerRole) => queues.get(kind) as Queue;

  const jobOptions = (kind: WorkerRole) => {
    const def = JOBS[kind];
    const keep = retention();
    return {
      attempts: def.attempts,
      backoff: { type: def.backoff.type, delay: def.backoff.delayMs },
      removeOnComplete: { age: keep.completed_s, count: keep.completed_max },
      removeOnFail: { age: keep.failed_s },
    };
  };

  const enqueue: Queues['enqueue'] = async (kind, payload) => {
    const def = JOBS[kind] as JobDefinition<z.ZodType>;
    const data = def.payload.parse(payload);
    await queue(kind).add(kind, data, { ...jobOptions(kind), jobId: queueJobId(kind, def.jobId(data)) });
  };

  const enqueueMany: Queues['enqueueMany'] = async (jobs) => {
    const byKind = new Map<WorkerRole, { name: string; data: unknown; opts: object }[]>();
    for (const { kind, payload } of jobs) {
      const def = JOBS[kind] as JobDefinition<z.ZodType>;
      const data = def.payload.parse(payload);
      const opts = { ...jobOptions(kind), jobId: queueJobId(kind, def.jobId(data)) };
      byKind.set(kind, [...(byKind.get(kind) ?? []), { name: kind, data, opts }]);
    }
    await Promise.all([...byKind].map(([kind, adds]) => queue(kind).addBulk(adds as Parameters<Queue['addBulk']>[0])));
  };

  const schedule: Queues['schedule'] = async (kind, payload, everyMs) => {
    const def = JOBS[kind] as JobDefinition<z.ZodType>;
    // Schedulers were once named by the kind alone; one left in the queue would keep adding jobs beside the new one.
    await queue(kind).removeJobScheduler(kind);
    // One scheduler per kind and payload: a job kind kept per chain or provider has one for each.
    await queue(kind).upsertJobScheduler(
      queueJobId(kind, def.jobId(def.payload.parse(payload))),
      { every: everyMs },
      { name: kind, data: def.payload.parse(payload), opts: jobOptions(kind) },
    );
  };

  /** One dead-letter entry per id, so a retried hand-off writes the same entry. */
  const park: Queues['park'] = async (kind, id, reason, payload) => {
    await (dead.get(kind) as Queue).add(kind, { reason, jobId: id, payload }, { jobId: id });
  };
  const deadLetter = (kind: WorkerRole, job: Job, reason: string) => park(kind, job.id as string, reason, job.data);

  const processor =
    (kind: WorkerRole, handler: NonNullable<Handlers[WorkerRole]>) => async (job: Job, token?: string) => {
      const def = JOBS[kind] as JobDefinition<z.ZodType>;
      const parsed = def.payload.safeParse(job.data);
      if (!parsed.success) {
        // A payload that fails its strict schema, an unknown version included, never succeeds on a retry.
        const reason = describeFailure(parsed.error);
        await deadLetter(kind, job, reason);
        throw new UnrecoverableError(reason);
      }
      const signal = AbortSignal.timeout(def.timeoutMs);
      const expired = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
      try {
        await Promise.race([
          (handler as (p: unknown, c: JobContext) => Promise<void>)(parsed.data, {
            signal,
            attempt: job.attemptsStarted,
          }),
          expired,
        ]);
      } catch (error) {
        if (error instanceof DeferJob) {
          await job.moveToDelayed(Date.now() + error.delayMs, token);
          throw new DelayedError(error.message);
        }
        // A handler's UnrecoverableError ends the job at once, with attempts left. Only failed runs spend attempts: a
        // deferred run started but did not fail.
        const final = error instanceof UnrecoverableError || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        if (final) await deadLetter(kind, job, describeFailure(error));
        throw error;
      }
    };

  return {
    enqueue,
    enqueueMany,
    schedule,
    park,
    start(roles, handlers) {
      for (const role of roles) if (!handlers[role]) throw new Error(`worker role ${role} has no handler`);
      for (const role of roles) {
        const def = JOBS[role];
        const worker = new Worker(def.queue, processor(role, handlers[role] as NonNullable<Handlers[WorkerRole]>), {
          connection,
          prefix,
          concurrency: def.concurrency,
        });
        worker.on('error', (error) => onError(error, `worker ${role}`));
        worker.on('failed', (job, error) => onError(error, `job ${job?.id ?? '?'} of ${role}`));
        workers.push(worker);
      }
    },
    async close() {
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all([...queues.values(), ...dead.values()].map((q) => q.close()));
      connection.disconnect();
    },
  };
}
