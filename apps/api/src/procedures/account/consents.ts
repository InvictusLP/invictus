import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { readAccount } from './me.ts';

// Withdrawn and repeated acceptances count once: the row is written only when no live one of that text exists.
const ACCEPT = `
INSERT INTO users.consents (principal_id, kind, text_version)
SELECT p.id, $1, $2 FROM users.principals p
WHERE p.id = nullif(current_setting('app.principal_id', true), '')::uuid
  AND NOT EXISTS (SELECT 1 FROM users.consents c WHERE c.kind = $1 AND c.text_version = $2 AND c.withdrawn_at IS NULL)`;

/**
 * Records the acceptance of one version of a consent text and answers the account. Only a text the app currently
 * requires can be accepted; accepting it again changes nothing.
 */
export const acceptConsent = handler('acceptConsent', ({ settings, clock }, { body }, call) => {
  const required = settings()['api.account'].consents;
  if (!required.some(({ kind, version }) => kind === body.kind && version === body.version)) {
    throw new AppError(400, 'unknown_consent', 'That is not a current version of the text');
  }
  return call.db(call.principal(), async (client) => {
    await client.query(ACCEPT, [body.kind, body.version]);
    return readAccount(client, required, Math.floor(clock.now() / 1000));
  });
});
