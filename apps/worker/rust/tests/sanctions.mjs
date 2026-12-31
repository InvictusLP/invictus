import { ofacAddresses } from '@invictus/providers';
import { fixture } from './fixture.mjs';

const eof = String.fromCharCode(26);
const publication = 'Sat, 10 Jan 2026 12:34:56 GMT';
const prefix = 'Digital Currency Address - ';
const evm = `0x${'Ab'.repeat(20)}`;
const key = '1'.repeat(32);
const main = (id, text) => `${id},"A, ""B""",,,,,,,,,,"${text}"\r\n`;
const valid = main(1, `${prefix}ETH ${evm}; ${prefix}SOL ${key.slice(0, 16)}`);
const extra = `1,${key.slice(16)}.\r\n${eof}`;
const rows = [];
for (const [csv, comments, stamp] of [
  [valid + eof, extra, publication],
  [valid + main(2, `${prefix}BSC ${evm},`) + eof, extra, publication],
  [valid, extra, publication],
  [valid + eof, extra, null],
  [valid + eof, extra, 'Sun, 11 Jan 2026 12:34:56 GMT'],
  [valid + valid + eof, extra, publication],
  [valid + main(2, `${prefix}SOL invalid`) + eof, extra, publication],
  [valid + main(2, `${prefix}ETH 0x123`) + eof, extra, publication],
  [valid + eof, `1,"bad${eof}`, publication],
  [eof, eof, publication],
  [main(3, `${prefix}ETH ${evm}`) + eof, eof, publication],
  [valid + main(2, 'bad delimiter').replace('\r\n', '\n') + main(3, 'end') + eof, extra, publication],
]) {
  let index = 0;
  const urls = [];
  const result = await ofacAddresses({
    fetch: async (url) => {
      urls.push(url);
      const first = index++ === 0;
      return {
        status: 200,
        lastModified: first ? publication : stamp,
        body: new TextEncoder().encode(first ? csv : comments),
      };
    },
  });
  const expected =
    result.addresses?.map(({ vm, address, entry }) => ({ vm, address: address.toString('hex'), entry })) ?? null;
  rows.push({ csv, comments, stamp, expected, urls });
}
if (rows[0].expected?.length !== 2) throw new Error('invalid test input');
fixture(new URL('fixtures/sanctions.json', import.meta.url), JSON.stringify(rows));
