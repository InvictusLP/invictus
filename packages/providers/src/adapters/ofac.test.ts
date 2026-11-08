import { base58 } from '@scure/base';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Deps } from './call.ts';
import { ofacAddresses, SDN_COMMENTS_URL, SDN_URL, sanctionedAddresses } from './ofac.ts';

const PUBLICATION = 'Fri, 06 Nov 2026 19:33:11 GMT';
const END = String.fromCharCode(26);
const SOL = base58.encode(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
/** A record of `sdn.csv`: twelve fields, the remarks last; a quote inside a quoted field is doubled. */
const row = (id: number, name: string, remarks: string) =>
  `${id},"${name.replaceAll('"', '""')}",-0- ,"CYBER2",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"${remarks.replaceAll('"', '""')}"`;
const file = (...rows: string[]) => `${rows.join('\r\n')}\r\n${END}`;
const LIST = file(
  row(
    1,
    'ACME, INC.',
    'a.k.a. "ACME"; Digital Currency Address - ETH 0xAbCdEfabcdefABCDEFabcdefabcdefABCDEFabcd; alt. Digital Currency Address - USDT 0x1111111111111111111111111111111111111111.',
  ),
  row(2, 'SOLO', `Digital Currency Address - SOL ${SOL};`),
  row(
    3,
    'TRON',
    'Digital Currency Address - TRX TNiq9AXBp9EjUqhDhrwrfvAA8U3GUQZH81; Digital Currency Address - XBT 1BoatSLRHtKNngkdXEeobR76b53LETtpyT',
  ),
  row(4, 'NOBODY', 'No address here.'),
);
/** `sdn_comments.csv`: the number and the rest of the remarks. */
const COMMENTS = file('4,"Digital Currency Address - ETH 0x2222222222222222222222222222222222222222;"');
const NO_COMMENTS = file();

const deps = (
  answers: Record<string, { status?: number; body: string; publication?: string | null }>,
): Deps & { urls: string[] } => {
  const urls: string[] = [];
  return {
    urls,
    now: () => 0,
    fetch: async (url) => {
      urls.push(url);
      const answer = answers[url] ?? { status: 404, body: '' };
      return {
        status: answer.status ?? 200,
        retryAfterS: undefined,
        lastModified: answer.publication === null ? undefined : (answer.publication ?? PUBLICATION),
        body: new TextEncoder().encode(answer.body),
      };
    },
  };
};

describe('sanctionedAddresses', () => {
  it('keeps the EVM and Solana addresses once each, drops other chains, and joins the overflow of an entry', () => {
    const found = sanctionedAddresses(
      `${LIST.replace(END, '')}${row(5, 'AGAIN', 'Digital Currency Address - ETH 0xabcdefabcdefabcdefabcdefabcdefabcdefabcd;')}\r\n${END}`,
      COMMENTS,
    );
    expect(found.map((a) => [a.vm, a.address.toString('hex'), a.entry])).toEqual([
      ['evm', 'abcdefabcdefabcdefabcdefabcdefabcdefabcd', 'SDN 5'],
      ['evm', '1'.repeat(40), 'SDN 1'],
      ['svm', Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('hex'), 'SDN 2'],
      ['evm', '2'.repeat(40), 'SDN 4'],
    ]);
  });

  it('rejects repeated main-list IDs, including entries without addresses', async () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), (id) => {
        const list = file(row(id, 'FIRST', 'none'), row(id, 'SECOND', 'Digital Currency Address - ETH invalid;'));
        expect(() => sanctionedAddresses(list, NO_COMMENTS)).toThrow('duplicate SDN ID');
      }),
    );
    const list = file(row(1, 'FIRST', 'none'), row(1, 'SECOND', 'none'));
    expect(await ofacAddresses(deps({ [SDN_URL]: { body: list }, [SDN_COMMENTS_URL]: { body: COMMENTS } }))).toEqual({
      unavailable: 'the list is malformed or incomplete',
    });
  });

  it('rejects repeated IDs sharing a large overflow', () => {
    const list = file(...Array.from({ length: 1_000 }, () => row(7, 'REPEATED', '')));
    const comments = file(`7,"${'x'.repeat(100_000)}"`);
    expect(() => sanctionedAddresses(list, comments)).toThrow('duplicate SDN ID');
  });

  it('joins multiple overflow fragments in order, including split addresses', () => {
    const list = file(row(7, 'SPLIT', 'Digital Currency Address - ETH 0x'));
    const comments = file('7,"33333333333333"', '8,"unrelated"', '7,"33333333333333333333333333;"');
    expect(sanctionedAddresses(list, comments).map((a) => a.address.toString('hex'))).toEqual(['3'.repeat(40)]);
  });

  it.each([
    ['ETH', '0x1234'],
    ['USDT', '0xzzzz'],
    ['SOL', 'not-base58!'],
    ['SOL', '1234'],
    ['ETH', ''],
  ])('rejects the entire list for malformed %s candidates', async (chain, address) => {
    const list = file(
      row(1, 'VALID', `Digital Currency Address - SOL ${SOL};`),
      row(2, 'INVALID', `Digital Currency Address - ${chain} ${address};`),
    );
    expect(() => sanctionedAddresses(list, NO_COMMENTS)).toThrow();
    expect(await ofacAddresses(deps({ [SDN_URL]: { body: list }, [SDN_COMMENTS_URL]: { body: NO_COMMENTS } }))).toEqual(
      { unavailable: 'the list is malformed or incomplete' },
    );
  });

  it('skips unsupported-chain candidates that are not valid addresses', () => {
    expect(
      sanctionedAddresses(
        file(row(1, 'OTHER', 'Digital Currency Address - XBT invalid!; Digital Currency Address - TRX malformed!;')),
        NO_COMMENTS,
      ),
    ).toEqual([]);
  });

  it('finds an address that the overflow splits across the two files', () => {
    const list = file(row(7, 'SPLIT', 'Digital Currency Address - ETH 0x33333333333333'));
    const comments = file('7,"33333333333333333333333333;"');
    expect(sanctionedAddresses(list, comments).map((a) => a.address.toString('hex'))).toEqual(['3'.repeat(40)]);
  });

  it('refuses text that is not the whole of a file: cut, a record of the wrong width, no end mark', () => {
    expect(() => sanctionedAddresses(LIST.slice(0, LIST.indexOf('SOLO') + 6), COMMENTS)).toThrow();
    expect(() => sanctionedAddresses(LIST.slice(0, LIST.indexOf('\r\n2,')), COMMENTS)).toThrow('end-of-file');
    expect(() => sanctionedAddresses(`1,"A",-0- \r\n${END}`, COMMENTS)).toThrow();
    expect(() => sanctionedAddresses(LIST, COMMENTS.replace(END, ''))).toThrow('end-of-file');
    expect(() => sanctionedAddresses(LIST, file('4,"a","b"'))).toThrow();
  });

  it('refuses a quote in the wrong place, which would hide or glue an address', () => {
    const glued = `${row(8, 'X', 'a').replace(/"a"$/, '"Digital Currency Address - ETH 0x4444444444444444444444444444444444444444"junk')}`;
    expect(() => sanctionedAddresses(file(glued), NO_COMMENTS)).toThrow();
    const inside = row(9, 'X', 'a').replace('"X"', 'X"Y');
    expect(() => sanctionedAddresses(file(inside), NO_COMMENTS)).toThrow();
  });
});

describe('ofacAddresses', () => {
  it.each([null, '', 'invalid', 'Thu, 05 Nov 2026 19:33:11 GMT'])(
    'rejects a missing, invalid or different publication stamp (%s)',
    async (publication) => {
      expect(
        await ofacAddresses(
          deps({
            [SDN_URL]: { body: LIST },
            [SDN_COMMENTS_URL]: { body: COMMENTS, publication },
          }),
        ),
      ).toEqual({ unavailable: 'the files have missing or mismatched publication times' });
    },
  );
  it.each([null, 'invalid'])(
    'rejects an unproven publication even when both stamps match (%s)',
    async (publication) => {
      expect(
        await ofacAddresses(
          deps({
            [SDN_URL]: { body: LIST, publication },
            [SDN_COMMENTS_URL]: { body: COMMENTS, publication },
          }),
        ),
      ).toEqual({ unavailable: 'the files have missing or mismatched publication times' });
    },
  );
  it('asks for both files once and returns the addresses of their join', async () => {
    const asked = deps({ [SDN_URL]: { body: LIST }, [SDN_COMMENTS_URL]: { body: COMMENTS } });
    const answer = await ofacAddresses(asked);
    expect(asked.urls).toEqual([SDN_URL, SDN_COMMENTS_URL]);
    expect('addresses' in answer && answer.addresses).toHaveLength(4);
  });

  it('is unavailable, never an empty or partial list, when a file fails, is cut, or holds no address', async () => {
    expect(await ofacAddresses(deps({ [SDN_URL]: { status: 500, body: '' } }))).toEqual({ unavailable: 'status 500' });
    expect(await ofacAddresses(deps({ [SDN_URL]: { body: LIST } }))).toEqual({ unavailable: 'status 404' });
    expect(
      await ofacAddresses(
        deps({ [SDN_URL]: { body: LIST.slice(0, LIST.length - 40) }, [SDN_COMMENTS_URL]: { body: COMMENTS } }),
      ),
    ).toEqual({
      unavailable: 'the list is malformed or incomplete',
    });
    expect(
      await ofacAddresses(deps({ [SDN_URL]: { body: LIST }, [SDN_COMMENTS_URL]: { body: COMMENTS.slice(0, 30) } })),
    ).toEqual({
      unavailable: 'the list is malformed or incomplete',
    });
    expect(
      await ofacAddresses(
        deps({ [SDN_URL]: { body: file(row(4, 'NOBODY', 'none')) }, [SDN_COMMENTS_URL]: { body: NO_COMMENTS } }),
      ),
    ).toEqual({
      unavailable: 'the list holds no address',
    });
  });
});
