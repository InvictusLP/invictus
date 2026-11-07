import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refreshSanctions } from '../../src/jobs/sanctions.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const END = String.fromCharCode(26);
const row = (id: number, remarks: string) =>
  `${id},"NAME ${id}",-0- ,"CYBER2",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"${remarks}"`;
const file = (...rows: string[]) => `${rows.join('\r\n')}\r\n${END}`;
const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const C = `0x${'c3'.repeat(20)}`;
const eth = (id: number, address: string) => row(id, `Digital Currency Address - ETH ${address};`);
/** The two files OFAC serves, as one fetch: the list and its overflow of remarks. */
const lists = (rows: string[], comments = file()) => ({
  fetch: async (url: string) => ({
    status: 200,
    lastModified: 'Fri, 06 Nov 2026 19:33:11 GMT',
    retryAfterS: undefined,
    body: new TextEncoder().encode(url.endsWith('sdn_comments.csv') ? comments : file(...rows)),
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
      await sql<{ address: string; list_entry: string }>`
        SELECT encode(address, 'hex') AS address, list_entry FROM compliance.sanctioned_addresses ORDER BY address`.execute(
        stack.owner,
      )
    ).rows;
  const refresh = (fetchDeps: ReturnType<typeof lists>, now: string) =>
    refreshSanctions({ db: stack.as('worker'), fetchDeps, now: new Date(now) });
  const clear = () => sql`DELETE FROM compliance.sanctioned_addresses`.execute(stack.owner);

  it('run twice gives the same addresses and entries, and an address that leaves the list leaves the table', async () => {
    await clear();
    const both = lists([eth(1, A), eth(2, B)]);
    expect(await refresh(both, '2027-01-11T08:00:00Z')).toEqual({ evm: 2, svm: 0, applied: true });
    const first = await stored();
    await refresh(both, '2027-01-11T20:00:00Z');
    expect(await stored()).toEqual(first);
    expect(first.map((r) => r.list_entry)).toEqual(['SDN 1', 'SDN 2']);

    await refresh(lists([eth(2, B)]), '2027-01-12T08:00:00Z');
    expect((await stored()).map((r) => r.address)).toEqual(['b2'.repeat(20)]);
  });

  it('replaces the list of the same day with a second one that omits an address', async () => {
    await clear();
    await refresh(lists([eth(1, A), eth(2, B)]), '2027-02-01T08:00:00Z');
    await refresh(lists([eth(2, B)]), '2027-02-01T20:00:00Z');
    expect((await stored()).map((r) => r.address)).toEqual(['b2'.repeat(20)]);
  });

  it('drops a copy older than what is stored, so a slow earlier read cannot undo a newer list', async () => {
    await clear();
    await refresh(lists([eth(1, A), eth(2, B)]), '2027-03-01T10:00:00Z');
    const stale = await refresh(lists([eth(3, C)]), '2027-03-01T09:00:00Z');
    expect(stale.applied).toBe(false);
    expect((await stored()).map((r) => r.address)).toEqual(['a1'.repeat(20), 'b2'.repeat(20)]);
  });

  it('counts an address that only the overflow file holds', async () => {
    await clear();
    const overflow = file(`2,"Digital Currency Address - ETH ${B};"`);
    await refresh(lists([eth(1, A), row(2, 'a.k.a. nothing')], overflow), '2027-04-01T00:00:00Z');
    expect((await stored()).map((r) => r.list_entry)).toEqual(['SDN 1', 'SDN 2']);
  });

  it('keeps the stored list when requests straddle a publication update', async () => {
    await clear();
    await refresh(lists([eth(1, A)]), '2027-05-01T00:00:00Z');
    const before = await stored();
    const source = lists([eth(2, B)]);
    const mismatched = {
      fetch: async (url: string) => ({
        ...(await source.fetch(url)),
        lastModified: url.endsWith('sdn_comments.csv')
          ? 'Sat, 07 Nov 2026 19:33:11 GMT'
          : 'Fri, 06 Nov 2026 19:33:11 GMT',
      }),
    };
    await expect(refresh(mismatched, '2027-05-02T00:00:00Z')).rejects.toThrow('publication');
    expect(await stored()).toEqual(before);
  });

  it('keeps the stored list when an answer cannot be read, is cut, or has a misplaced quote', async () => {
    await clear();
    await refresh(lists([eth(1, A)]), '2027-05-01T00:00:00Z');
    const before = await stored();
    const failing = { fetch: async () => ({ status: 503, retryAfterS: undefined, body: new Uint8Array() }) };
    await expect(refresh(failing as never, '2027-05-02T00:00:00Z')).rejects.toThrow('no sanctions list: status 503');
    const cut = {
      fetch: async () => ({
        status: 200,
        lastModified: 'Fri, 06 Nov 2026 19:33:11 GMT',
        retryAfterS: undefined,
        body: new TextEncoder().encode(`${eth(9, A)}\r\n`),
      }),
    };
    await expect(refresh(cut as never, '2027-05-02T00:00:00Z')).rejects.toThrow('incomplete');
    const glued = lists([eth(9, A).replace(/;"$/, ';"junk')]);
    await expect(refresh(glued, '2027-05-02T00:00:00Z')).rejects.toThrow('incomplete');
    expect(await stored()).toEqual(before);
  });
});
