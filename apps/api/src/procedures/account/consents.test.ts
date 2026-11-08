import { describe, expect, it, vi } from 'vitest';
import type { PrivateClient } from '../../auth/db.ts';
import type { Call, Ctx } from '../../http/bind.ts';
import { defaultSettings, settingsSchemas } from '../../settings.ts';
import { acceptConsent } from './consents.ts';

vi.mock('./me.ts', () => ({ readAccount: vi.fn(async () => ({})) }));

function setup(version: string, rowCount = 1) {
  const query = vi.fn().mockResolvedValue({ rowCount });
  const client = { query } as unknown as PrivateClient;
  const ctx = {
    settings: () => ({
      ...defaultSettings,
      'api.account': { open: true, consents: [{ kind: 'terms', version, url: '/legal/terms' }] },
    }),
    clock: { now: () => 1000 },
  } as unknown as Ctx;
  const call = {
    principal: () => 'principal',
    ip: '192.0.2.1',
    db: async (_principal, run) => run(client),
  } as Call;
  return {
    query,
    run: (requested = version) => acceptConsent.run(ctx, { body: { kind: 'terms', version: requested } }, call),
  };
}

describe('consent audit versions', () => {
  it('audits the configured version as written', async () => {
    const { query, run } = setup('2.1-rev:1');
    await run();
    expect(query.mock.calls[0]?.[1]).toEqual(['terms', '2.1-rev:1']);
    expect(query.mock.calls[1]).toEqual([
      'SELECT audit.append($1, $2, $3, $4, $5, $6)',
      ['principal', 'principal', 'consent_accept', 'terms', JSON.stringify({ version: '2.1-rev:1' }), '192.0.2.1'],
    ]);
  });

  it.each(['private text', '2/rev1', '版本2', ''])('is not a version the settings accept: %j', (version) => {
    const consent = { kind: 'terms', version, url: '/legal/terms' };
    expect(settingsSchemas['api.account'].safeParse({ open: true, consents: [consent] }).success).toBe(false);
  });

  it('does not audit a repeated acceptance', async () => {
    const { query, run } = setup('2.1-rev:1', 0);
    await run();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects an unconfigured version before writing', () => {
    const { query, run } = setup('2.1-rev:1');
    expect(() => run('2.2')).toThrow('That is not a current version of the text');
    expect(query).not.toHaveBeenCalled();
  });
});
