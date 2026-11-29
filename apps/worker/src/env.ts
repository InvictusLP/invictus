import { chainsEnv } from '@invictus/chains';
import { parseEnv, probeEnv, telemetryEnv } from '@invictus/config';
import { JOBS } from '@invictus/schemas/internal';
import { z } from 'zod';

/** A role is a job kind; the kind's loop, if it has one, runs in the process that holds the role. */
export type WorkerRole = keyof typeof JOBS;
const roleNames = Object.keys(JOBS) as [WorkerRole, ...WorkerRole[]];

const roles = z
  .string()
  .max(1024)
  .transform((text) => text.split(',').map((part) => part.trim()))
  .pipe(z.array(z.enum(roleNames)).min(1))
  .transform((list) => [...new Set(list)]);

/** This app's variables, composed with the fragments of the packages it uses. This file alone reads the environment. */
export const workerEnv = {
  ...chainsEnv,
  ...probeEnv,
  ...telemetryEnv,
  /** Comma-separated job kinds this process runs. */
  WORKER_ROLES: roles,
  /** The Postgres the worker reads and writes. */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** The queue Redis, where the job queues are kept. */
  QUEUE_REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  /** The cache Redis, where live pool fields and the due sets are kept. */
  CACHE_REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  /** Codex's key, for the bars of days older than the replay window; without it those days are left. */
  CODEX_API_KEY: z.preprocess((value) => (value === '' ? undefined : value), z.string().min(1).max(256).optional()),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) =>
  parseEnv(source, workerEnv);
