import { writeFileSync } from 'node:fs';
import { parseTokenMetadata } from '../../../../packages/chains/src/evm/token-metadata.ts';
import { readTokenMetadataOnce } from '../../src/loops/token-metadata/run.ts';

const word = (data) => ({ ok: true, data: '0x' + data.padEnd(64, '0') });
const text = (s) => word(Buffer.from(s).toString('hex'));
const decimals = (n) => word(n.toString(16).padStart(64, '0'));
const cases = [
  [text(' Name '), text(' WETH '), decimals(18)],
  [text('Control\x01inside'), text(' ZERO '), decimals(0)],
  [text('Missing'), text('BAD'), decimals(37)],
  [{ ok: false }, { ok: false }, { ok: false }],
  [text('Large'), text('MAX'), decimals(36)],
];
const failures = new Map();
const page = cases.map((_, i) => ({ token_id: String(i + 1), address: (i + 1).toString(16).padStart(40, '0') }));
const results = [];
for (let i = 0; i < 3; i++) {
  let facts;
  const report = await readTokenMetadataOnce({
    chain: 'eip155:8453',
    settings: { batch: 5, max_attempts: 2 },
    cursor: '0',
    failures,
    next: async () => page,
    read: async (addresses) => addresses.map((a) => parseTokenMetadata(cases[Number(BigInt(a)) - 1])),
    write: async (rows) => {
      facts = rows;
      return rows.length;
    },
  });
  results.push({ facts, report });
}
writeFileSync(new URL('fixtures/token-facts.json', import.meta.url), JSON.stringify({ cases, results }));
