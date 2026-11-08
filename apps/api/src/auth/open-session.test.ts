import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { type OpenRequest, openSession } from './open-session.ts';

const request: OpenRequest = {
  privyUserId: 'did:privy:test',
  tokenHash: Buffer.alloc(32, 1),
  device: 'test',
  previousHash: Buffer.alloc(32, 2),
  inviteCode: undefined,
  open: true,
  ip: '192.0.2.1',
};

function database(status = 'active', failCommit = false, existing = true, failAudit = false, carried = true) {
  const events: string[] = [];
  const release = vi.fn();
  const query = vi.fn(async (sql: string, _values?: unknown[]) => {
    events.push(sql);
    if (sql === 'COMMIT' && failCommit) throw new Error('commit failed');
    if (sql.includes('audit.append') && failAudit) throw new Error('audit failed');
    if (sql.includes('users.principals')) return { rows: [], rowCount: existing ? 1 : 0 };
    if (sql.includes('users.resume_session'))
      return { rows: carried ? [{ principal_id: 'previous-owner' }] : [], rowCount: carried ? 1 : 0 };
    if (sql.includes('users.open_session')) {
      return { rows: [{ principal_id: 'principal', principal_status: status }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const connect = vi.fn(async () => ({ query, release }));
  const pool = { connect } as unknown as pg.Pool;
  return { pool, events, release, query, connect };
}

describe('session admission and revocation ordering', () => {
  it.each(['status', 'invitation'])('does not tombstone after a rejected %s check', async (reason) => {
    const db = database(reason === 'status' ? 'suspended' : 'active');
    const tombstone = vi.fn(async () => undefined);
    await expect(openSession(db.pool, { ...request, open: reason !== 'invitation' }, tombstone)).rejects.toMatchObject({
      status: 403,
    });
    expect(tombstone).not.toHaveBeenCalled();
    expect(db.events.indexOf('ROLLBACK')).toBeLessThan(db.events.findIndex((sql) => sql.includes('audit.append')));
    expect(db.events).not.toContain('COMMIT');
    expect(db.release).toHaveBeenCalledOnce();
  });

  it.each([false, true])('tombstones before row revocation and commit (commit failure: %s)', async (failCommit) => {
    const db = database('active', failCommit);
    const opened = openSession(db.pool, request, async () => {
      db.events.push('TOMBSTONE');
    });
    if (failCommit) await expect(opened).rejects.toThrow('commit failed');
    else await expect(opened).resolves.toEqual({ principal: 'principal' });
    const tombstone = db.events.indexOf('TOMBSTONE');
    expect(tombstone).toBeGreaterThan(0);
    expect(tombstone).toBeLessThan(db.events.findIndex((sql) => sql.startsWith('UPDATE users.sessions')));
    expect(tombstone).toBeLessThan(db.events.indexOf('COMMIT'));
    if (failCommit) expect(db.events.at(-1)).toBe('ROLLBACK');
  });

  it('rolls back without revoking or committing when the tombstone fails', async () => {
    const db = database();
    await expect(
      openSession(db.pool, request, async () => {
        throw new Error('HSET failed');
      }),
    ).rejects.toThrow('HSET failed');
    expect(db.events.at(-1)).toBe('ROLLBACK');
    expect(db.events).not.toContain('COMMIT');
    expect(db.events.some((sql) => sql.startsWith('UPDATE users.sessions'))).toBe(false);
  });
});

describe('session audits', () => {
  it.each([false, true])('records a refusal after rollback with an existing principal: %s', async (existing) => {
    const db = database('suspended', false, existing);
    await expect(openSession(db.pool, request)).rejects.toMatchObject({ status: 403, code: 'account_unavailable' });
    const audits = db.query.mock.calls.filter(([sql]) => sql.includes('audit.append'));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.[1]).toEqual([
      'principal',
      existing ? 'principal' : null,
      'sign_in_refused',
      null,
      JSON.stringify({ reason: 'account_unavailable' }),
      request.ip,
    ]);
    expect(db.connect).toHaveBeenCalledOnce();
    expect(db.release).toHaveBeenCalledOnce();
  });

  it.each(['status', 'invitation'])('preserves the %s refusal when the audit fails', async (reason) => {
    const db = database(reason === 'status' ? 'suspended' : 'active', false, false, true);
    await expect(openSession(db.pool, { ...request, open: false })).rejects.toMatchObject({
      status: 403,
      code: reason === 'status' ? 'account_unavailable' : 'invite_required',
    });
    expect(db.connect).toHaveBeenCalledOnce();
    expect(db.release).toHaveBeenCalledOnce();
  });

  it.each([false, true])('audits only a carried session that is found: %s', async (carried) => {
    const db = database('active', false, true, false, carried);
    await openSession(db.pool, request);
    const audits = db.query.mock.calls.filter(([sql]) => sql.includes('audit.append'));
    expect(audits.map((call) => call[1])).toEqual([
      ...(carried ? [['principal', 'principal', 'session_revoke', 'previous-owner', '{}', request.ip]] : []),
      ['principal', 'principal', 'sign_in', null, JSON.stringify({ method: 'privy' }), request.ip],
    ]);
    expect(db.events.indexOf('COMMIT')).toBeGreaterThan(
      db.events.map((sql) => sql.includes('audit.append')).lastIndexOf(true),
    );
  });

  it('rolls back revocation and admission if their audit fails', async () => {
    const db = database('active', false, true, true);
    await expect(openSession(db.pool, request)).rejects.toThrow('audit failed');
    expect(db.events.at(-1)).toBe('ROLLBACK');
    expect(db.events).not.toContain('COMMIT');
  });
});
