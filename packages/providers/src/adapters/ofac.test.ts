import { base58 } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { fakeDeps } from '../../tests/fakes/fetch.ts';
import { csvRecords, ofacAddresses, SDN_URL, sanctionedAddresses } from './ofac.ts';

const SOL = base58(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const row = (id: number, name: string, remarks: string) =>
  `${id},"${name}",-0- ,"CYBER2",-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,-0- ,"${remarks}"`;
const CSV = `${[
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
].join('\r\n')}\r\n\x1a`;

describe('csvRecords', () => {
  it('reads quoted commas, doubled quotes and line breaks inside a field', () => {
    expect([...csvRecords('a,"b,c","d ""e"""\r\n1,"x\ny",\n')]).toEqual([
      ['a', 'b,c', 'd "e"'],
      ['1', 'x\ny', ''],
    ]);
  });
});

describe('sanctionedAddresses', () => {
  it('keeps the EVM and Solana addresses once each, and drops other chains', () => {
    const found = sanctionedAddresses(
      `${CSV.replace('\x1a', '')}${row(5, 'AGAIN', 'Digital Currency Address - ETH 0xabcdefabcdefabcdefabcdefabcdefabcdefabcd;')}\r\n\x1a`,
    );
    expect(found.map((a) => [a.vm, a.address.toString('hex'), a.entry])).toEqual([
      ['evm', 'abcdefabcdefabcdefabcdefabcdefabcdefabcd', 'SDN 5'],
      ['evm', '1'.repeat(40), 'SDN 1'],
      ['svm', Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('hex'), 'SDN 2'],
    ]);
  });
});

describe('a text that is not the whole list', () => {
  it('is refused: cut inside a field, cut at a record, with a record of the wrong width, or without the end mark', () => {
    expect(() => sanctionedAddresses(CSV.slice(0, CSV.indexOf('SOLO') + 6))).toThrow();
    expect(() => sanctionedAddresses(CSV.slice(0, CSV.indexOf('\r\n2,')))).toThrow('end-of-file');
    expect(() => sanctionedAddresses(`1,"A",-0- \r\n\x1a`)).toThrow('fields');
    expect(() => sanctionedAddresses(CSV.replace('\x1a', ''))).toThrow('end-of-file');
  });
});

describe('ofacAddresses', () => {
  it('asks the list once and returns its addresses', async () => {
    const deps = fakeDeps({ body: CSV });
    const answer = await ofacAddresses(deps);
    expect(deps.urls).toEqual([SDN_URL]);
    expect('addresses' in answer && answer.addresses).toHaveLength(3);
  });

  it('is unavailable, never an empty list, when the answer fails or holds no address', async () => {
    expect(await ofacAddresses(fakeDeps({ status: 500 }))).toEqual({ unavailable: 'status 500' });
    expect(await ofacAddresses(fakeDeps({ body: CSV.slice(0, CSV.length - 40) }))).toEqual({
      unavailable: 'the list is malformed or incomplete',
    });
    expect(await ofacAddresses(fakeDeps({ body: `${row(4, 'NOBODY', 'none')}\r\n\x1a` }))).toEqual({
      unavailable: 'the list holds no address',
    });
  });
});
