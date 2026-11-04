import { z } from 'zod';

/** The `system.settings` value `indexer.audit`; every field has a default below. */
export const auditSettingsSchema = z
  .object({
    /** Flushed ranges waiting for the audit; the oldest go to the re-check when it is full. */
    queueCapacity: z.int().min(1).max(1_000_000),
    /** The widest block span one audit read covers. */
    span: z.int().min(1).max(10_000),
    /** Receipt reads in flight at once while a difference is confirmed. */
    receiptConcurrency: z.int().min(1).max(32),
  })
  .strict();

export type AuditSettings = z.infer<typeof auditSettingsSchema>;

export const defaultAuditSettings: AuditSettings = { queueCapacity: 10_000, span: 1000, receiptConcurrency: 8 };
