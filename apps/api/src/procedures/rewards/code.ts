import { HANDLE_COOLDOWN_DAYS } from '@invictus/contracts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

const UNIQUE_VIOLATION = '23505';
const COOLDOWN_SECONDS = HANDLE_COOLDOWN_DAYS * 86_400;

type Held = { code: string | null; set: string | null };

// The caller's own row (row-level security), locked so two claims of one account do not race on the cooldown.
const OWN = `
SELECT referral_code AS code, extract(epoch FROM code_set_at)::bigint::text AS set
FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid FOR UPDATE`;
const RESERVED = "SELECT 1 FROM users.reserved_handles WHERE name = lower($1) AND kind IN ('code', 'both')";

/** When the code can next change: the cooldown after it was set, or null once that is past or it was never set. */
const changeableAt = (held: Held, nowSeconds: number): number | null => {
  const at = held.set === null ? null : Number(held.set) + COOLDOWN_SECONDS;
  return at !== null && at > nowSeconds ? at : null;
};

/**
 * Claims a referral code, first come, first served: 409 `reserved`, `taken` or `change_cooldown`. Claiming the code the
 * account already holds (in any letter case) answers it unchanged and leaves its cooldown running. The link is the
 * web's own origin and `/@code`, the code as it is kept.
 */
export const claimReferralCode = handler(
  'claimReferralCode',
  ({ clock, webOrigin }, { body }, call): Promise<Output<'claimReferralCode'>> =>
    call.db(call.principal(), async (client) => {
      const now = Math.floor(clock.now() / 1000);
      const held = (await client.query<Held>(OWN)).rows[0];
      if (!held) throw new Error('the principal of a session has no row');
      const answer = (code: string, set: number | null) => ({
        code,
        link: `${webOrigin}/@${code}`,
        changeableAt: changeableAt({ code, set: set === null ? null : String(set) }, now),
      });
      if (held.code?.toLowerCase() === body.code.toLowerCase()) return answer(held.code, Number(held.set));
      if (changeableAt(held, now) !== null)
        throw new AppError(409, 'change_cooldown', `The code can change once ${HANDLE_COOLDOWN_DAYS} days have passed`);
      if ((await client.query(RESERVED, [body.code])).rowCount)
        throw new AppError(409, 'reserved', 'That code is kept');
      try {
        await client.query(
          `UPDATE users.principals SET referral_code = $1, code_set_at = to_timestamp($2)
           WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid`,
          [body.code, now],
        );
      } catch (error) {
        if ((error as { code?: string }).code === UNIQUE_VIOLATION)
          throw new AppError(409, 'taken', 'That code is taken');
        throw error;
      }
      return answer(body.code, now);
    }),
);
