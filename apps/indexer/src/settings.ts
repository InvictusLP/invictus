import { loadSettings, type SettingsRow } from '@invictus/config';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import { z } from 'zod';
import { defaultSolanaSettings, solanaSettingsSchema } from './chains/solana/settings.ts';
import { auditSettingsSchema, defaultAuditSettings } from './engine/audit/settings.ts';
import { defaultFollowSettings, followSettingsSchema } from './engine/follow/settings.ts';
import { defaultRuntimeSettings, runtimeSettingsSchema } from './engine/runtime/settings.ts';

/** The `system.settings` value `indexer.engine`: what one running chain is built with. */
export const engineSettingsSchema = z
  .object({
    /** Pools published at once after a flush. */
    publishConcurrency: z.int().min(1).max(64),
    /** Live Redis calls sent in one round trip. */
    pipelineBatch: z.int().min(1).max(1000),
    /** What a pool's swap stream keeps for a live topic: its length, and the seconds an idle one lives. */
    swapStreamLength: z.int().min(50).max(10_000),
    swapStreamTtlSeconds: z.int().min(60).max(604_800),
    /** The shortest wait before the pool directory is read again for a pool it lacks. */
    directoryRefreshMs: z.int().min(1000).max(3_600_000),
    /** The header ring: it must hold the widest range. */
    ringSize: z.int().min(16).max(4096),
    /** Foreign addresses remembered, and for how long. */
    rejectedCap: z.int().min(1).max(1_000_000),
    rejectedTtlMs: z.int().min(1000).max(604_800_000),
    /** Addresses per verification Multicall, calls in flight, and calls allowed to wait. */
    verifyBatch: z.int().min(1).max(1000),
    verifyConcurrency: z.int().min(1).max(32),
    verifyQueue: z.int().min(0).max(10_000),
    multicall: z.strictObject({
      gasPerMember: z.int().min(1).max(30_000_000),
      maxReturnBytes: z.int().min(32).max(1_048_576),
      maxMembers: z.int().min(1).max(1_000),
    }),
  })
  .strict();

const defaultEngineSettings = {
  publishConcurrency: 8,
  pipelineBatch: 200,
  swapStreamLength: 200,
  swapStreamTtlSeconds: 86_400,
  directoryRefreshMs: 30_000,
  ringSize: 512,
  rejectedCap: 100_000,
  rejectedTtlMs: 86_400_000,
  verifyBatch: 200,
  verifyConcurrency: 2,
  verifyQueue: 64,
  multicall: { gasPerMember: 500_000, maxReturnBytes: 4096, maxMembers: 200 },
} as const satisfies z.infer<typeof engineSettingsSchema>;

/** The indexer's keys of `system.settings`, each with its schema and default. */
export const settingSchemas = {
  'indexer.runtime': runtimeSettingsSchema,
  'indexer.follow': followSettingsSchema,
  'indexer.audit': auditSettingsSchema,
  'indexer.engine': engineSettingsSchema,
  'indexer.solana': solanaSettingsSchema,
} as const;

export const settingDefaults = {
  'indexer.runtime': defaultRuntimeSettings,
  'indexer.follow': defaultFollowSettings,
  'indexer.audit': defaultAuditSettings,
  'indexer.engine': defaultEngineSettings,
  'indexer.solana': defaultSolanaSettings,
} as const;

/** `system.settings` is not in the generated types, so its rows are read as text. */
export const readSettingRows = (db: Kysely<DB>) => async (): Promise<readonly SettingsRow[]> =>
  (await sql<SettingsRow>`SELECT key, value FROM system.settings`.execute(db)).rows;

export const loadIndexerSettings = (options: {
  read: () => Promise<readonly SettingsRow[]>;
  onInvalid: (key: string) => void;
  onError: (error: unknown) => void;
  refreshMs: number;
}) => loadSettings({ schemas: settingSchemas, defaults: settingDefaults, ...options });
