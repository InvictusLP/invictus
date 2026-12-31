import { z } from 'zod';

/** The widest span a setting may name: the audit's header ring is sized for it, so a refreshed setting always fits. */
export const MAX_AUDIT_SPAN = 2000;

/** The `system.settings` value `indexer.audit`; every field has a default below. */
export const auditSettingsSchema = z
  .object({
    /** Flushed ranges waiting for the audit; the oldest go to the re-check when it is full. */
    queueCapacity: z.int().min(1).max(1_000_000),
    /** The widest block span one audit read covers. */
    span: z.int().min(1).max(MAX_AUDIT_SPAN),
    /** Receipt reads in flight at once while a difference is confirmed. */
    receiptConcurrency: z.int().min(1).max(32),
    /** Header reads in flight at once while another operator's logs of a range are checked. */
    headerConcurrency: z.int().min(1).max(32),
    /** How long the audit waits after a read of the other operator failed before it asks again. */
    retryMs: z.int().min(1000).max(3_600_000),
    softKeys: z.int().min(1).max(950_000).default(50_000),
    hardKeys: z.int().min(50_001).max(1_000_000).default(100_000),
    maxSpans: z.int().min(1).max(1_000_000).default(50_000),
  })
  .strict()
  .refine((s) => s.hardKeys - s.softKeys >= 50_000);

export type AuditSettings = z.infer<typeof auditSettingsSchema>;

export const defaultAuditSettings: AuditSettings = {
  queueCapacity: 10_000,
  span: 1000,
  receiptConcurrency: 8,
  headerConcurrency: 8,
  retryMs: 30_000,
  softKeys: 50_000,
  hardKeys: 100_000,
  maxSpans: 50_000,
};
