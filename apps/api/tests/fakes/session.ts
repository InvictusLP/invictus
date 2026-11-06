import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import { cacheSession } from '../../src/auth/sessions.ts';
import { defaultSettings } from '../../src/settings.ts';

export type Opened = { principal: string; cookie: string; hash: string };

/** What sign-in does: opens a session through the definer function as role `api`, and caches it for the gate. */
export async function openSession(api: pg.Pool, redis: Redis, privyUser: string, device = 'Firefox on Linux') {
  const cookie = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(cookie).digest();
  const { rows } = await api.query<{ principal_id: string }>('SELECT * FROM users.open_session($1, $2, $3, $4)', [
    privyUser,
    hash,
    device,
    'ID',
  ]);
  const principal = rows[0]?.principal_id ?? '';
  await cacheSession(redis, 'local', {
    hash: hash.toString('hex'),
    principal,
    nowMs: Date.now(),
    absoluteMs: defaultSettings['api.gate'].sessionAbsoluteMs,
  });
  return { principal, cookie, hash: hash.toString('hex') } satisfies Opened;
}
