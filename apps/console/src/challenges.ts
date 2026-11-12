import { randomBytes } from 'node:crypto';

type Entry = { challenge: string; kind: 'enrol' | 'sign-in'; maintainerId: string | null; expiresAt: number };

const MAX_ENTRIES = 1000;

/**
 * The challenges handed out and not yet answered, each good for one answer within `ttlMs`. In memory: the console
 * runs as one instance, a restart only makes a person ask again, and the store is bounded so asking cannot fill it.
 */
export function createChallenges(now: () => Date, ttlMs = 300_000) {
  const entries = new Map<string, Entry>();
  return {
    put(challenge: string, kind: Entry['kind'], maintainerId: string | null): string {
      const at = now().getTime();
      for (const [id, entry] of entries) if (entry.expiresAt <= at) entries.delete(id);
      // The oldest goes first when the store is full.
      if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
      const id = randomBytes(18).toString('base64url');
      entries.set(id, { challenge, kind, maintainerId, expiresAt: at + ttlMs });
      return id;
    },
    /** The challenge for `id`, removed so it cannot be answered twice; undefined when unknown, expired or of another kind. */
    take(id: string, kind: Entry['kind']): Pick<Entry, 'challenge' | 'maintainerId'> | undefined {
      const entry = entries.get(id);
      entries.delete(id);
      return entry && entry.kind === kind && entry.expiresAt > now().getTime() ? entry : undefined;
    },
  };
}
