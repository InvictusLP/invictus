import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateLoginAlerts } from '../../src/jobs/alert-login.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const P = '01900000-0000-7000-8000-00000000000a';
const T0 = new Date('2027-01-10T12:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe('sign-in alerts', () => {
  let stack: Stack;
  const run = (now: Date, batch = 1) => evaluateLoginAlerts(stack.as('worker'), now, batch, 600);
  const session = (n: number, seconds: number) =>
    sql`INSERT INTO users.sessions (principal_id, token_hash, created_at)
      VALUES (${P}, decode(${String(n).padStart(2, '0').repeat(32)}, 'hex'), ${at(seconds)})`.execute(stack.owner);
  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.raw(table)}`.execute(stack.owner)).rows[0]?.n);

  beforeAll(async () => {
    stack = await openStack();
    await sql`INSERT INTO users.principals (id) VALUES (${P})`.execute(stack.owner);
    await sql`INSERT INTO alert.rules (principal_id, kind, subject, condition, delivery, schema_version)
      VALUES (${P}, 'new-login', NULL, '{}', '{"channels":["inbox","telegram"],"cooldownSeconds":0,"quietHours":null,"digest":"off"}', 1)`.execute(
      stack.owner,
    );
  }, 120_000);
  afterAll(() => stack.close());

  it('says nothing for the first session, which is the sign-up', async () => {
    await session(1, -30);
    expect(await run(at(0))).toEqual({ signIns: 0, notified: 0 });
  });

  it('notifies once per later session in the lookback, however often the pass repeats', async () => {
    await session(2, -20);
    await session(3, -10);
    expect(await run(at(0))).toEqual({ signIns: 2, notified: 2 });
    expect(await run(at(30))).toEqual({ signIns: 2, notified: 0 });
    expect(await count('alert.notifications')).toBe(2);
    expect(await count('alert.deliveries')).toBe(2);
  });

  it('leaves a session older than the lookback and a muted rule alone', async () => {
    expect(await run(at(100_000))).toEqual({ signIns: 0, notified: 0 });
    await sql`UPDATE alert.rules SET muted_until = ${at(1000)}`.execute(stack.owner);
    await session(4, 5);
    expect(await run(at(10))).toEqual({ signIns: 3, notified: 0 });
    expect(await count('alert.notifications')).toBe(2);
  });
});
