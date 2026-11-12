import { createHash, randomBytes } from 'node:crypto';
import { recordAudit } from '../../audit.ts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

/** Crockford base32 without I, L, O and U: the 32 characters the contract's code is spelled with. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Eight characters of five random bits each (40 bits): `byte & 31` is uniform because 32 divides 256. */
const newCode = (): string => Array.from(randomBytes(8), (byte) => ALPHABET[byte & 31]).join('');

const hashOf = (code: string): Buffer => createHash('sha256').update(code).digest();

const LINKED = "SELECT 1 FROM users.identities WHERE provider = 'telegram' AND unlinked_at IS NULL";
// One row per account: a new code replaces the one before it.
const SAVE = `
INSERT INTO users.telegram_link_codes (principal_id, code_hash, expires_at)
VALUES ($1, $2, to_timestamp($3))
ON CONFLICT (principal_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at`;

/**
 * Makes the one-time code the user sends to the bot. Only its hash is stored, so the code is shown once; a new code
 * ends the one before it. An account with a chat already linked is 409: unlinking comes first.
 */
export const createTelegramLinkCode = handler('createTelegramLinkCode', ({ settings, clock }, _input, call) => {
  const principal = call.principal();
  return call.db(principal, async (client) => {
    if ((await client.query(LINKED)).rowCount) throw new AppError(409, 'telegram_linked', 'A chat is already linked');
    const code = newCode();
    const expiresAt = Math.floor(clock.now() / 1000) + settings()['api.telegram'].linkSeconds;
    await client.query(SAVE, [principal, hashOf(code), expiresAt]);
    return { code, expiresAt };
  });
});

/**
 * Links the chat that sent a live code to the code's account. The same 404 answers an unknown, expired or used code,
 * so a guess learns nothing; a Telegram user already linked to another account is 409 and the code stays. Without the
 * keys the chat is stored under, nothing is stored (503).
 */
export const createTelegramLink = handler('createTelegramLink', async ({ telegramKeys, services }, { body }, call) => {
  if (!telegramKeys) throw new AppError(503, 'telegram_unavailable', 'Linking is not available now');
  const subject = telegramKeys.subjectOf(body.telegramUser);
  const client = await services.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ status: 'linked' | 'invalid' | 'taken'; principal_id: string | null }>(
      'SELECT status, principal_id FROM users.link_telegram($1, $2, $3)',
      [hashOf(body.code), subject, telegramKeys.sealChat(body.chatId, subject)],
    );
    const row = result.rows[0];
    if (row?.status === 'linked' && row.principal_id)
      await recordAudit(client, {
        action: 'identity_link',
        principal: row.principal_id,
        subject: 'telegram',
        details: { method: 'code' },
        ip: call.ip,
      });
    await client.query('COMMIT');
    if (row?.status === 'linked') return undefined;
    if (row?.status === 'taken') throw new AppError(409, 'telegram_taken', 'That Telegram user is linked elsewhere');
    throw new AppError(404, 'not_found', 'No such code');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
});
