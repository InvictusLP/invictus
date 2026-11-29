import { BlockList, isIP } from 'node:net';
import { z } from 'zod';

const cidr = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/** The `system.settings` value `console.access`: how long a session lives, who may reach the console, how fast. */
export const accessSchema = z
  .object({
    sessionIdleMs: z.int().min(60_000).max(86_400_000),
    sessionAbsoluteMs: z.int().min(60_000).max(86_400_000),
    /** Addresses and ranges allowed to reach the console; empty refuses every address (default-deny). */
    ipAllowlist: z.array(cidr).max(200),
    /** Requests one address may make a minute before it is refused with 429. */
    perMinute: z.int().min(1).max(10_000),
  })
  .strict()
  .refine((value) => value.sessionIdleMs <= value.sessionAbsoluteMs, { message: 'idle must not exceed absolute' });

export type AccessSettings = z.infer<typeof accessSchema>;

export const defaultAccess: AccessSettings = {
  sessionIdleMs: 3_600_000,
  sessionAbsoluteMs: 28_800_000,
  ipAllowlist: [],
  perMinute: 120,
};

/** The `system.settings` value `console.health`: when a figure of the health screen counts as stale, and its window. */
export const healthSchema = z
  .object({
    /** A head, a cursor or a provider check older than this many seconds is shown stale. */
    staleAfterSeconds: z.int().min(5).max(86_400),
    /** The hours of provider calls an error rate counts. */
    windowHours: z.int().min(1).max(168),
  })
  .strict();

export type HealthSettings = z.infer<typeof healthSchema>;

export const defaultHealth: HealthSettings = { staleAfterSeconds: 120, windowHours: 24 };

/** The `system.settings` value `console.operations`: when a submitted or pending operation counts as stuck. */
export const operationsSchema = z
  .object({
    /** An operation still submitted or pending after this many minutes is listed as stuck. */
    stuckAfterMinutes: z.int().min(1).max(10_080),
    /** The most stuck operations one read lists. */
    limit: z.int().min(1).max(500),
  })
  .strict();

export type OperationsSettings = z.infer<typeof operationsSchema>;

export const defaultOperations: OperationsSettings = { stuckAfterMinutes: 30, limit: 100 };

/** The `system.settings` value `console.analytics`: the days the analytics screen counts back. */
export const analyticsSchema = z
  .object({
    /** The UTC days of sign-ups one read shows, today included. */
    windowDays: z.int().min(1).max(366),
  })
  .strict();

export type AnalyticsSettings = z.infer<typeof analyticsSchema>;

export const defaultAnalytics: AnalyticsSettings = { windowDays: 30 };

/** The `system.settings` value `console.deliveries`: the hours back a failed alert delivery counts. */
export const deliveriesSchema = z
  .object({
    /** Failed deliveries are counted for the channel when they failed within this many hours. */
    windowHours: z.int().min(1).max(720),
  })
  .strict();

export type DeliveriesSettings = z.infer<typeof deliveriesSchema>;

export const defaultDeliveries: DeliveriesSettings = { windowHours: 24 };

/** Whether `address` may reach the console: only an address in the list; an empty list refuses every address. */
export function allowed(list: readonly string[], address: string): boolean {
  if (list.length === 0) return false;
  const block = new BlockList();
  for (const entry of list) {
    const [base = '', bits] = entry.split('/');
    const family = isIP(base) === 6 ? 'ipv6' : 'ipv4';
    if (bits === undefined) block.addAddress(base, family);
    else block.addSubnet(base, Number(bits), family);
  }
  const plain = address.replace(/^::ffff:/, '');
  const family = isIP(plain) === 6 ? 'ipv6' : 'ipv4';
  return isIP(plain) !== 0 && block.check(plain, family);
}

/**
 * The settings the console may change: each with its schema and the default a process uses while no row exists. A
 * setting whose schema is not here is listed and never changed: the console does not guess what a process accepts.
 */
export const registry: Readonly<Record<string, { schema: z.ZodType; fallback: unknown }>> = {
  'console.access': { schema: accessSchema, fallback: defaultAccess },
  'console.health': { schema: healthSchema, fallback: defaultHealth },
  'console.analytics': { schema: analyticsSchema, fallback: defaultAnalytics },
  'console.operations': { schema: operationsSchema, fallback: defaultOperations },
  'console.deliveries': { schema: deliveriesSchema, fallback: defaultDeliveries },
};
