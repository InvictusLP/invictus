import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digestText, sendDigests } from '../../src/jobs/alert-digest.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const P1 = '01900000-0000-7000-8000-0000000000a1';
const P2 = '01900000-0000-7000-8000-0000000000a2';
const P3 = '01900000-0000-7000-8000-0000000000a3';
// "Now" is 06:00 UTC on 2027-01-11; the digest is of the whole of 2027-01-10.
const NOW = new Date('2027-01-11T06:00:00Z');
const at = (iso: string) => new Date(iso);

describe('daily digests', () => {
  let stack: Stack;
  const run = (now = NOW, batch = 1) => sendDigests(stack.as('worker'), now, batch, 20);
  const delivery = (digest: string) => ({
    channels: ['inbox', 'telegram'],
    cooldownSeconds: 0,
    quietHours: null,
    digest,
  });
  const rule = async (principal: string, digest: string, channels = ['inbox', 'telegram']) =>
    (
      await sql<{ id: string }>`
        INSERT INTO alert.rules (principal_id, kind, subject, condition, delivery, schema_version)
        VALUES (${principal}, 'out-of-range', 'position:x', '{}', ${JSON.stringify({ ...delivery(digest), channels })}::jsonb, 1)
        RETURNING id`.execute(stack.owner)
    ).rows[0]?.id ?? '';
  const note = (principal: string, ruleId: string, title: string, when: string) =>
    sql`INSERT INTO alert.notifications (principal_id, rule_id, kind, title, href, created_at)
      VALUES (${principal}, ${ruleId}, 'out-of-range', ${title}, '/positions', ${at(when)})`.execute(stack.owner);
  const deliveries = async () =>
    (
      await sql<{ principal_id: string; message: { text: string; href: string; kind: string }; status: string }>`
        SELECT principal_id::text, message, status FROM alert.deliveries ORDER BY principal_id`.execute(stack.owner)
    ).rows;

  beforeAll(async () => {
    stack = await openStack();
    for (const p of [P1, P2, P3]) await sql`INSERT INTO users.principals (id) VALUES (${p})`.execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('writes the text: the total, each title with its count largest first, and what was cut', () => {
    const lines = [
      { title: 'B', n: 1 },
      { title: 'A', n: 3 },
      { title: 'C', n: 1 },
    ];
    expect(digestText('2027-01-10', lines, 2)).toBe(
      'Daily digest of 2027-01-10: 5 alerts\n- A (x3)\n- B\nand 1 more kinds',
    );
    expect(digestText('2027-01-10', [{ title: 'A', n: 1 }], 5)).toBe('Daily digest of 2027-01-10: 1 alert\n- A');
    expect(digestText('d', [{ title: 'x'.repeat(5000), n: 1 }], 5)).toHaveLength(4096);
  });

  it('makes one Telegram delivery per account from what its daily rules stored that day, and nothing else', async () => {
    const daily = await rule(P1, 'daily');
    const instant = await rule(P1, 'off');
    const inboxOnly = await rule(P2, 'daily', ['inbox']);
    const other = await rule(P3, 'daily');
    await note(P1, daily, 'A position left its range', '2027-01-10T01:00:00Z');
    await note(P1, daily, 'A position left its range', '2027-01-10T23:59:59Z');
    await note(P1, daily, 'A position is near the edge of its range', '2027-01-10T12:00:00Z');
    await note(P1, instant, 'Not a digest rule', '2027-01-10T12:00:00Z');
    await note(P1, daily, 'Before the day', '2027-01-09T23:59:59Z');
    await note(P1, daily, 'After the day', '2027-01-11T00:00:00Z');
    await note(P2, inboxOnly, 'Inbox only', '2027-01-10T12:00:00Z');
    expect(P3).toBeDefined();
    expect(other).toBeDefined();
    expect(await run()).toEqual({ accounts: 1, digests: 1 });
    const made = await deliveries();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      principal_id: P1,
      status: 'pending',
      message: {
        kind: 'alert',
        href: '/alerts',
        text: 'Daily digest of 2027-01-10: 3 alerts\n- A position left its range (x2)\n- A position is near the edge of its range',
      },
    });
    const info = await sql<{ title: string; payload: { digest: string } }>`
      SELECT title, payload FROM alert.notifications WHERE kind = 'info'`.execute(stack.owner);
    expect(info.rows).toEqual([{ title: 'Daily digest: 3 alerts', payload: { digest: '2027-01-10' } }]);
  });

  it('adds nothing when the pass repeats, even late, and gives a later day its own digest', async () => {
    expect(await run(at('2027-01-11T22:00:00Z'))).toEqual({ accounts: 1, digests: 0 });
    expect(await deliveries()).toHaveLength(1);
    const daily =
      (
        await sql<{
          id: string;
        }>`SELECT id FROM alert.rules WHERE principal_id = ${P1} AND delivery ->> 'digest' = 'daily'`.execute(
          stack.owner,
        )
      ).rows[0]?.id ?? '';
    await note(P1, daily, 'Next day', '2027-01-11T10:00:00Z');
    expect(await run(at('2027-01-12T01:00:00Z'))).toEqual({ accounts: 1, digests: 1 });
    expect(await deliveries()).toHaveLength(2);
  });

  it('pages through accounts', async () => {
    const daily = await rule(P3, 'daily');
    await note(P3, daily, 'Third', '2027-01-12T05:00:00Z');
    const dailyTwo = await rule(P2, 'daily');
    await note(P2, dailyTwo, 'Second', '2027-01-12T05:00:00Z');
    expect(await run(at('2027-01-13T00:30:00Z'), 1)).toEqual({ accounts: 2, digests: 2 });
  });
});
