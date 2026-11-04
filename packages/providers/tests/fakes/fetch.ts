import { readFileSync } from 'node:fs';
import type { Deps } from '../../src/adapters/call.ts';

export const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8');

/** A guarded fetch that answers every call with one canned reply and records the URLs asked. */
export const fakeDeps = (
  reply: { status?: number; body?: string; retryAfterS?: number } | Error,
): Deps & { urls: string[] } => {
  const urls: string[] = [];
  return {
    urls,
    now: () => 1_793_000_000,
    fetch: async (url) => {
      urls.push(url);
      if (reply instanceof Error) throw reply;
      return {
        status: reply.status ?? 200,
        retryAfterS: reply.retryAfterS,
        body: new TextEncoder().encode(reply.body ?? ''),
      };
    },
  };
};
