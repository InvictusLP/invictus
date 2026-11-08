import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { PrivateClient } from '../../auth/db.ts';
import type { Call, Ctx } from '../../http/bind.ts';
import { defaultSettings } from '../../settings.ts';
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
  it.each(['2+rev1', '2/rev1', 'private text with spaces', '版本2'])(
    'audits the exact configured version %s as a digest',
    async (version) => {
      const { query, run } = setup(version);
      await run();
      expect(query.mock.calls[0]?.[1]).toEqual(['terms', version]);
      expect(query.mock.calls[1]).toEqual([
        'SELECT audit.append($1, $2, $3, $4, $5, $6)',
        [
          'principal',
          'principal',
          'consent_accept',
          'terms',
          JSON.stringify({ versionHash: createHash('sha256').update(version).digest('hex') }),
          '192.0.2.1',
        ],
      ]);
    },
  );

  it('keeps distinct version identities', async () => {
    const first = setup('2+rev1');
    const second = setup('2/rev1');
    await first.run();
    await second.run();
    expect(first.query.mock.calls[1]?.[1][4]).not.toBe(second.query.mock.calls[1]?.[1][4]);
  });

  it('does not audit a repeated acceptance', async () => {
    const { query, run } = setup('2+rev1', 0);
    await run();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects an unconfigured version before writing', () => {
    const { query, run } = setup('2+rev1');
    expect(() => run('2/rev1')).toThrow('That is not a current version of the text');
    expect(query).not.toHaveBeenCalled();
  });
});
