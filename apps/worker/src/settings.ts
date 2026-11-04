import { loadSettings, type SettingsRow } from '@invictus/config';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';

const ms = z.int().min(1).max(3_600_000);
const seconds = z.int().min(1).max(31_536_000);

/**
 * The worker's keys of `system.settings`, each with its schema and default. A row that is missing or invalid gives
 * the default. The lease keeps `renew < drain < ttl`: a holder stops working before its lease can lapse.
 */
export const settingSchemas = {
  'worker.lease': z
    .strictObject({ ttl_ms: ms, renew_ms: ms, drain_ms: ms })
    .refine((lease) => lease.renew_ms < lease.drain_ms && lease.drain_ms < lease.ttl_ms, {
      message: 'renew_ms < drain_ms < ttl_ms',
    }),
  'worker.outbox': z.strictObject({ batch: z.int().min(1).max(5_000), poll_ms: ms, rebuild_window_s: seconds }),
  'worker.queue_retention': z.strictObject({
    completed_s: seconds,
    completed_max: z.int().min(0).max(1_000_000),
    failed_s: seconds,
  }),
} as const;

export type QueueRetention = z.infer<(typeof settingSchemas)['worker.queue_retention']>;

export const settingDefaults = {
  'worker.lease': { ttl_ms: 15_000, renew_ms: 5_000, drain_ms: 10_000 },
  'worker.outbox': { batch: 500, poll_ms: 500, rebuild_window_s: 86_400 },
  'worker.queue_retention': { completed_s: 86_400, completed_max: 10_000, failed_s: 604_800 },
} as const satisfies { [K in keyof typeof settingSchemas]: z.infer<(typeof settingSchemas)[K]> };

/** `system.settings` is not in the generated types, so its rows are read as text. */
export const readSettingRows = (db: Kysely<DB>) => async (): Promise<readonly SettingsRow[]> =>
  (await sql<SettingsRow>`SELECT key, value FROM system.settings`.execute(db)).rows;

export const loadWorkerSettings = (options: {
  read: () => Promise<readonly SettingsRow[]>;
  onInvalid: (key: string) => void;
  onError: (error: unknown) => void;
  refreshMs: number;
}) => loadSettings({ schemas: settingSchemas, defaults: settingDefaults, ...options });
