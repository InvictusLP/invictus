import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeIdempotencyKeys } from '../../src/jobs/idempotency-purge.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

describe('idempotency purge', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  it('deletes the expired keys in batches, never an unexpired one, and finds nothing the second time', async () => {
    const now = new Date('2027-01-10T00:00:00Z');
    const principal = await sql<{ id: string }>`INSERT INTO users.principals DEFAULT VALUES RETURNING id`.execute(
      stack.owner,
    );
    const id = principal.rows[0]?.id as string;
    await sql`
      INSERT INTO system.idempotency_keys (principal_id, key, route, request_hash, resource, response_status, expires_at)
      SELECT ${id}::uuid, 'key-' || lpad(n::text, 6, '0'), 'POST /x', decode(repeat('ab', 32), 'hex'), 'operations/' || n, 201,
        CASE WHEN n <= 25 THEN ${now}::timestamptz - make_interval(secs => n) ELSE ${now}::timestamptz + interval '1 hour' END
      FROM generate_series(1, 30) AS n`.execute(stack.owner);

    expect(await purgeIdempotencyKeys(stack.as('worker'), now, 10)).toBe(25);
    const left = async () =>
      Number(
        (await sql<{ n: string }>`SELECT count(*) AS n FROM system.idempotency_keys`.execute(stack.owner)).rows[0]?.n,
      );
    expect(await left()).toBe(5);
    expect(await purgeIdempotencyKeys(stack.as('worker'), now, 10)).toBe(0);
    expect(await left()).toBe(5);
  });
});
