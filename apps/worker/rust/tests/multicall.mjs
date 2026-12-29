import { encodeAbiParameters } from 'viem';
import { multicall } from '../../../../packages/chains/src/evm/multicall.ts';
import { tokenMetadataMembers } from '../../../../packages/chains/src/evm/token-metadata.ts';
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
fixture(new URL('fixtures/multicall.json', import.meta.url), JSON.stringify({ members, limits, rows }));
