import { AccessTokenError } from '@invictus/wallets';
import { recordAudit } from '../../audit.ts';
import type { VendorLogin } from '../../auth/identity-directory.ts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { readAccount } from './me.ts';

const PRINCIPAL =
  "SELECT privy_user_id FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
// Telegram links are written by the bot's own flow and are not the vendor's to change.
const LIVE = `
SELECT id, provider, subject FROM users.identities
WHERE unlinked_at IS NULL AND provider IN ('google', 'wallet') ORDER BY id LIMIT 200`;
const LINK = 'INSERT INTO users.identities (principal_id, provider, subject) VALUES ($1, $2, $3)';
const UNLINK = 'UPDATE users.identities SET unlinked_at = now() WHERE id = $1 AND unlinked_at IS NULL';

const UNAVAILABLE = () =>
  new AppError(503, 'identities_unavailable', 'Linked logins cannot be read now', { retryAfterSeconds: 30 });

const same = (a: VendorLogin, b: VendorLogin) => a.provider === b.provider && a.subject === b.subject;

/**
 * Reads the account's linked login methods again from the vendor after a link or an unlink, and answers the account.
 * The token must be a fresh one of the session's own user, and the vendor itself is asked what is linked (the check
 * fails closed): a login it no longer lists is unlinked, a new one is linked, each with an audit record, in one
 * transaction. A login another account holds is 409. Running it again changes nothing.
 */
export const syncIdentities = handler(
  'syncIdentities',
  async ({ identityDirectory, signIn, settings, clock }, { body }, call) => {
    if (!identityDirectory || !signIn) throw UNAVAILABLE();
    const principal = call.principal();
    const privyUserId = (
      await call.db(
        principal,
        async (client) => (await client.query<{ privy_user_id: string | null }>(PRINCIPAL)).rows[0],
      )
    )?.privy_user_id;
    const claims = await signIn.checks.verifyAccessToken(body.privyToken).catch((error: unknown) => {
      if (error instanceof AccessTokenError) {
        throw error.reason === 'keys-unavailable'
          ? UNAVAILABLE()
          : new AppError(401, 'invalid_token', 'The token was refused');
      }
      throw error;
    });
    if (!privyUserId || claims.userId !== privyUserId)
      throw new AppError(403, 'token_not_account', 'The token is not this account’s');
    const vendor = await identityDirectory.listLogins(privyUserId).catch(() => {
      throw UNAVAILABLE();
    });
    return call.db(principal, async (client) => {
      const held = (await client.query<{ id: string } & VendorLogin>(LIVE)).rows;
      for (const row of held.filter((row) => !vendor.some((login) => same(login, row)))) {
        await client.query(UNLINK, [row.id]);
        await recordAudit(client, {
          action: 'identity_unlink',
          principal,
          details: { provider: row.provider },
          ip: call.ip,
        });
      }
      for (const login of vendor.filter((login) => !held.some((row) => same(login, row)))) {
        try {
          await client.query(LINK, [principal, login.provider, login.subject]);
        } catch (error) {
          if ((error as { code?: string }).code === '23505')
            throw new AppError(409, 'identity_taken', 'This login is linked to another account');
          throw error;
        }
        await recordAudit(client, {
          action: 'identity_link',
          principal,
          details: { provider: login.provider },
          ip: call.ip,
        });
      }
      return readAccount(client, settings()['api.account'].consents, Math.floor(clock.now() / 1000));
    });
  },
);
