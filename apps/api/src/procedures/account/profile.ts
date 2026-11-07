import { HANDLE_COOLDOWN_DAYS, type HandleKind, type HandleState, referralCode, username } from '@invictus/contracts';
import type { PrivateClient } from '../../auth/db.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

type Held = { username: string | null; set: string | null; code: string | null };

// The caller's own row (row-level security) with the time the username was set, as epoch seconds.
const OWN = `
SELECT username, extract(epoch FROM username_set_at)::bigint::text AS set, referral_code AS code
FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid`;
const RESERVED = `SELECT 1 FROM users.reserved_handles WHERE name = lower($1) AND kind IN ($2, 'both')`;
const COOLDOWN_SECONDS = HANDLE_COOLDOWN_DAYS * 86_400;

const own = async (client: PrivateClient, lock = false): Promise<Held> => {
  const row = (await client.query<Held>(lock ? `${OWN} FOR UPDATE` : OWN)).rows[0];
  if (!row) throw new Error('the principal of a session has no row');
  return row;
};

/** When the username can next change: the cooldown after it was set, or null once that is past or it was never set. */
const changeableAt = (held: Held, nowSeconds: number): number | null => {
  const at = held.set === null ? null : Number(held.set) + COOLDOWN_SECONDS;
  return at !== null && at > nowSeconds ? at : null;
};

const profile = (held: Held, nowSeconds: number): Output<'getProfile'> => ({
  username: held.username,
  usernameChangeableAt: changeableAt(held, nowSeconds),
});

/** The account's username and when it can next change. */
export const getProfile = handler('getProfile', ({ clock }, _input, call) =>
  call.db(call.principal(), async (client) => profile(await own(client), Math.floor(clock.now() / 1000))),
);

const SYNTAX = { username, code: referralCode } as const;
const same = (kind: HandleKind, held: Held, value: string) =>
  (kind === 'username' ? held.username : held.code)?.toLowerCase() === value.toLowerCase();

/** What a claim of `value` would meet: a name kept for INVICTUS or held by another account is not available. */
async function stateOf(client: PrivateClient, kind: HandleKind, value: string, held: Held): Promise<HandleState> {
  if (!SYNTAX[kind].safeParse(value).success) return 'invalid';
  if (same(kind, held, value)) return 'yours';
  if ((await client.query(RESERVED, [value, kind])).rowCount) return 'reserved';
  const taken = await client.query<{ taken: boolean }>('SELECT users.handle_taken($1, $2) AS taken', [kind, value]);
  return taken.rows[0]?.taken ? 'taken' : 'available';
}

/** Says whether a username or referral code could be claimed now; it holds nothing back. */
export const checkHandle = handler('checkHandle', (_ctx, { query }, call) =>
  call.db(call.principal(), async (client) => ({
    kind: query.kind,
    value: query.value,
    state: await stateOf(client, query.kind, query.value, await own(client)),
  })),
);

const UNIQUE_VIOLATION = '23505';

/**
 * Claims a username, first come, first served: 409 `reserved`, `taken` or `change_cooldown`. Claiming the one the
 * account already holds answers the profile unchanged and leaves its cooldown running.
 */
export const claimUsername = handler('claimUsername', ({ clock }, { body }, call) =>
  call.db(call.principal(), async (client) => {
    const now = Math.floor(clock.now() / 1000);
    const held = await own(client, true);
    if (same('username', held, body.username)) return profile(held, now);
    if (changeableAt(held, now) !== null) {
      throw new AppError(
        409,
        'change_cooldown',
        `The username can change once ${HANDLE_COOLDOWN_DAYS} days have passed`,
      );
    }
    if ((await client.query(RESERVED, [body.username, 'username'])).rowCount) {
      throw new AppError(409, 'reserved', 'That username is kept');
    }
    try {
      await client.query(
        `UPDATE users.principals SET username = $1, username_set_at = to_timestamp($2)
         WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid`,
        [body.username, now],
      );
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION)
        throw new AppError(409, 'taken', 'That username is taken');
      throw error;
    }
    return profile({ ...held, username: body.username, set: String(now) }, now);
  }),
);
