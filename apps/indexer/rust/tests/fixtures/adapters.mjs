import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { encodeAbiParameters, toEventSelector, toHex } from 'viem';
import config from '../../../config.ts';
import { emptyDraft } from '../../../src/engine/define.ts';
import { createBatchContext } from '../../../src/engine/indexing/context.ts';
import { createDecoder } from '../../../src/engine/indexing/decode.ts';
import { dispatch } from '../../../src/engine/indexing/dispatch.ts';
import { topicsOf } from '../../../src/engine/indexing/topics.ts';
import { buildRegistry } from '../../../src/engine/registry.ts';
import { groups } from './events.mjs';

const registry = buildRegistry(config);
const enabled = registry.pairs.map((entry) => {
  const chain = entry.chain.id;
  const pair = `${entry.protocol}/${entry.variant.name}`;
  const contracts = entry.variant.deployments
    .filter((d) => d.chain === chain)
    .map((d) => [d.address.toLowerCase(), `${pair}/${d.role[0].toLowerCase()}${d.role.slice(1)}`]);
  return { chain, pair, contracts, live: topicsOf([entry]), audit: topicsOf([entry], 'Swap') };
});
const file = new URL('../../src/evm/enabled.json', import.meta.url);
if (!existsSync(file) || !isDeepStrictEqual(JSON.parse(readFileSync(file, 'utf8')), enabled)) {
  writeFileSync(file, `${JSON.stringify(enabled, null, 2)}\n`);
}
const rows = [];
const word = (n) => toHex(n, { size: 32 });
const address = toHex(1, { size: 20 });
const values = {
  amount0: 13n,
  amount1: -7n,
  amount0In: 13n,
  amount1Out: 7n,
  amount1In: 0n,
  amount0Out: 0n,
  amountDeltas: (13n << 128n) + BigInt.asUintN(128, -7n),
  amountsIn: word(11n),
  protocolFees: word(2n),
  amountsOut: word(7n << 128n),
  activeId: 8388609,
  sqrtPriceX96: 2n ** 96n,
  liquidity: 77n,
  tick: -1,
  fee: 3000,
};
for (const { protocol, variant, chain } of config.enabled) {
  const pair = `${protocol}/${variant}`;
  const v = config.protocols.find((p) => p.name === protocol).variants[variant];
  const source = Object.keys(v.sources).find((name) => v.handlers[`${name}:Swap`]);
  const spec = v.sources[source];
  const event = spec.abi.find((e) => e.type === 'event' && e.name === 'Swap');
  const topics = [toEventSelector(event)],
    params = [],
    args = [];
  for (const input of event.inputs) {
    const x =
      values[input.name] ??
      (input.type === 'address' ? address : input.type === 'bytes32' ? word(1) : input.name === 'id' ? 8388609 : 0);
    if (input.indexed) topics.push(encodeAbiParameters([input], [x]));
    else {
      params.push(input);
      args.push(x);
    }
  }
  const data = encodeAbiParameters(params, args);
  const log = {
    address,
    topics,
    data,
    blockHash: word(1),
    transactionHash: word(2),
    blockNumber: '0x1',
    transactionIndex: '0x0',
    logIndex: '0x0',
  };
  const decoded = createDecoder(pair, new Map(Object.entries(v.sources)))(log, source, 1000);
  if (!decoded.args) throw Error(`${pair} failed to decode`);
  const pool = spec.poolOf ? `${address}:${decoded.args.id}` : address;
  const draft = emptyDraft();
  if (v.family === 'bin') draft.binStep = 10;
  if (v.family === 'reserve') {
    draft.reserve0 = 31n;
    draft.reserve1 = 19n;
  }
  const batch = createBatchContext(chain, new Map([[pool, draft]]));
  dispatch([decoded], () => ({ pool, handler: v.handlers[decoded.key] }), batch);
  const [swap] = batch.output().swaps;
  const role =
    source === 'PoolManager'
      ? 'poolManager'
      : pair === 'ramses/v2' || pair === 'uniswap/v2' || pair === 'ramses/dlmm'
        ? 'pair'
        : 'pool';
  rows.push({
    chain,
    pair,
    contract: `${pair}/${role}`,
    topics,
    data,
    pool,
    amount0: swap.amount0,
    amount1: swap.amount1,
    fee: swap.feePpb,
    tick: swap.tick ?? null,
    bin: swap.activeBinId ?? null,
  });
}
const lines = rows.map((row) => JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
writeFileSync(new URL('adapters.txt', import.meta.url), `${lines.join('\n')}\n`);
const events = groups().map(({ output: _output, ...row }) =>
  JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
);
writeFileSync(new URL('events.txt', import.meta.url), `${events.join('\n')}\n`);
