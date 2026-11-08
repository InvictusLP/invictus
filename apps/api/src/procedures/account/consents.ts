import { createHash } from 'node:crypto';
import { recordAudit } from '../../audit.ts';
import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { readAccount } from './me.ts';

// Withdrawn and repeated acceptances count once: the row is written only when no live one of that text exists.
const ACCEPT = `
INSERT INTO users.consents (principal_id, kind, text_version)
SELECT p.id, $1, $2 FROM users.principals p
WHERE p.id = nullif(current_setting('app.principal_id', true), '')::uuid
ON CONFLICT (principal_id, kind, text_version) WHERE withdrawn_at IS NULL DO NOTHING`;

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
    // Only a new acceptance is recorded: a repeat writes no row, so it leaves no audit record.
    const accepted = await client.query(ACCEPT, [body.kind, body.version]);
    if (accepted.rowCount)
      await recordAudit(client, {
        action: 'consent_accept',
        principal: call.principal(),
        subject: body.kind,
        // Versions are arbitrary text; retain their identity without recording that text.
        details: { versionHash: createHash('sha256').update(body.version).digest('hex') },
        ip: call.ip,
      });
    return readAccount(client, required, Math.floor(clock.now() / 1000));
  });
});
