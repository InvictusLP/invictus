import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshSanctions } from '../../src/jobs/sanctions.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const row = (id: number, remarks: string) =>
  `${id},"NAME ${id}",-0- ,"CYBER2",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"${remarks}"`;
const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const list = (...rows: string[]) => ({
  fetch: async () => ({
    status: 200,
    retryAfterS: undefined,
    body: new TextEncoder().encode(`${rows.join('\r\n')}\r\n\x1a`),
  }),
});

describe('sanctions job', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  }, 120_000);
  afterAll(() => stack.close());

  const stored = async () =>
    (
      await sql<{ vm: string; address: string; list_entry: string; refreshed_at: Date }>`
        SELECT vm, encode(address, 'hex') AS address, list_entry, refreshed_at FROM compliance.sanctioned_addresses
        ORDER BY address`.execute(stack.owner)
    ).rows;

  it('run twice gives the same rows, and an address that leaves the list leaves the table', async () => {
    const db = stack.as('worker');
    const monday = new Date('2027-01-11T08:00:00Z');
    const both = list(row(1, `Digital Currency Address - ETH ${A};`), row(2, `Digital Currency Address - ETH ${B};`));
    expect(await refreshSanctions({ db, fetchDeps: both, now: monday })).toEqual({ evm: 2, svm: 0 });
    const first = await stored();
    await refreshSanctions({ db, fetchDeps: both, now: new Date('2027-01-11T20:00:00Z') });
    expect(await stored()).toEqual(first);
    expect(first.map((r) => r.list_entry)).toEqual(['SDN 1', 'SDN 2']);

    await refreshSanctions({
      db,
      fetchDeps: list(row(2, `Digital Currency Address - ETH ${B};`)),
      now: new Date('2027-01-12T08:00:00Z'),
    });
    expect((await stored()).map((r) => r.address)).toEqual(['b2'.repeat(20)]);
  });

  it('replaces the list of the same day with a second one that omits an address', async () => {
    const db = stack.as('worker');
    const day = new Date('2027-02-01T08:00:00Z');
    await refreshSanctions({
      db,
      fetchDeps: list(row(1, `Digital Currency Address - ETH ${A};`), row(2, `Digital Currency Address - ETH ${B};`)),
      now: day,
    });
    await refreshSanctions({
      db,
      fetchDeps: list(row(2, `Digital Currency Address - ETH ${B};`)),
      now: new Date('2027-02-01T20:00:00Z'),
    });
    expect((await stored()).map((r) => r.address)).toEqual(['b2'.repeat(20)]);
  });

  it('keeps the stored list when the answer cannot be read', async () => {
    const db = stack.as('worker');
    const before = await stored();
    const failing = { fetch: async () => ({ status: 503, retryAfterS: undefined, body: new Uint8Array() }) };
    await expect(refreshSanctions({ db, fetchDeps: failing, now: new Date('2027-01-13T00:00:00Z') })).rejects.toThrow(
      'no sanctions list: status 503',
    );
    expect(await stored()).toEqual(before);
    // A cut answer holding a valid address is no list either: nothing already stored is deleted.
    const cut = {
      fetch: async () => ({
        status: 200,
        retryAfterS: undefined,
        body: new TextEncoder().encode(`${row(9, `Digital Currency Address - ETH ${A};`)}\r\n`),
      }),
    };
    await expect(refreshSanctions({ db, fetchDeps: cut, now: new Date('2027-01-13T00:00:00Z') })).rejects.toThrow(
      'incomplete',
    );
    expect(await stored()).toEqual(before);
  });
});
