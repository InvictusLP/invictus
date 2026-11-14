import { randomBytes } from 'node:crypto';

const MAX_ENTRIES = 1000;

/**
 * Values handed out by id and answered once within `ttlMs`: the challenges of a ceremony, the grant of a step-up. In
 * memory: the console runs as one instance, a restart only makes a person ask again, and the store is bounded so
 * asking cannot fill it.
 */
export function createOneShot<T>(now: () => Date, ttlMs = 300_000) {
  const entries = new Map<string, { value: T; expiresAt: number }>();
  return {
    put(value: T): string {
      const at = now().getTime();
      for (const [id, entry] of entries) if (entry.expiresAt <= at) entries.delete(id);
      // The oldest goes first when the store is full.
      if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
      const id = randomBytes(18).toString('base64url');
      entries.set(id, { value, expiresAt: at + ttlMs });
      return id;
    },
    /** The value for `id`, removed so it cannot be used twice; undefined when unknown or expired. */
    take(id: string): T | undefined {
      const entry = entries.get(id);
      entries.delete(id);
      return entry && entry.expiresAt > now().getTime() ? entry.value : undefined;
    },
  };
}
