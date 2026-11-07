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
};

function database(status = 'active', failCommit = false) {
  const events: string[] = [];
  const release = vi.fn();
  const query = vi.fn(async (sql: string) => {
    events.push(sql);
    if (sql === 'COMMIT' && failCommit) throw new Error('commit failed');
    if (sql.includes('users.open_session')) {
      return { rows: [{ principal_id: 'principal', principal_status: status }], rowCount: 1 };
    }
    return { rows: [], rowCount: sql.includes('users.resume_session') ? 1 : 0 };
  });
  const pool = { connect: async () => ({ query, release }) } as unknown as pg.Pool;
  return { pool, events, release };
}

describe('session admission and revocation ordering', () => {
  it.each(['status', 'invitation'])('does not tombstone after a rejected %s check', async (reason) => {
    const db = database(reason === 'status' ? 'suspended' : 'active');
    const tombstone = vi.fn(async () => undefined);
    await expect(openSession(db.pool, { ...request, open: reason !== 'invitation' }, tombstone)).rejects.toMatchObject({
      status: 403,
    });
    expect(tombstone).not.toHaveBeenCalled();
    expect(db.events.at(-1)).toBe('ROLLBACK');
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
