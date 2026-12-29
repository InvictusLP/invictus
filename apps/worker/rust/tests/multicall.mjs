import { encodeAbiParameters } from 'viem';
import { multicall } from '../../../../packages/chains/src/evm/multicall.ts';
import { tokenMetadataMembers } from '../../../../packages/chains/src/evm/token-metadata.ts';
import { chainReads } from '../../src/chain-read.ts';
import { fixture } from './fixture.mjs';

const limits = { gasPerMember: 500000, maxReturnBytes: 32, maxMembers: 3 };
const members = tokenMetadataMembers(`0x${'ab'.repeat(20)}`);
const rows = [];
for (const block of [undefined, 501]) {
  const response = encodeAbiParameters(
    [
      {
        type: 'tuple[]',
        components: [
          { name: 'success', type: 'bool' },
          { name: 'returnData', type: 'bytes' },
        ],
      },
    ],
    [
      [
        { success: true, returnData: '0x1234' },
        { success: false, returnData: '0xab' },
        { success: true, returnData: `0x${'ff'.repeat(33)}` },
      ],
    ],
  );
  let request;
  const transport = {
    async call({ params, validate }) {
      request = params;
      validate(response);
    },
  };
  const results = await multicall(transport, 'live', members, limits, block);
  rows.push({ block: block ?? null, request, response, results: results.map((r) => (r.ok ? r.data : null)) });
}
const header = {
  number: '0x1f5',
  timestamp: '0x7b',
  hash: '0x' + '01'.repeat(32),
  parentHash: '0x' + '02'.repeat(32),
  logsBloom: '0x' + '00'.repeat(256),
};
const calls = [];
const head = await chainReads(
  {
    call: async ({ method, params, validate }) => {
      calls.push([method, params]);
      const answer = method === 'eth_getBlockByNumber' ? header : rows[1].response;
      validate(answer);
      return answer;
    },
  },
  () => limits,
).head(members);
const pinned = { header, calls, block: head.block };
fixture(new URL('fixtures/multicall.json', import.meta.url), JSON.stringify({ members, limits, rows, pinned }));
