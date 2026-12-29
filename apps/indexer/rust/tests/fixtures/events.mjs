import { encodeAbiParameters, keccak256, parseAbiParameters, toEventSelector, toHex } from 'viem';
import config from '../../../config.ts';
import { createBatchContext } from '../../../src/engine/indexing/context.ts';
import { createDecoder } from '../../../src/engine/indexing/decode.ts';
import { dispatch } from '../../../src/engine/indexing/dispatch.ts';
import { buildRegistry } from '../../../src/engine/registry.ts';

const registry = buildRegistry(config);
const word = (n) => toHex(n, { size: 32 });
const addr = (n) => toHex(n, { size: 20 });
const token0 = `0x${'11'.repeat(20)}`;
const token1 = `0x${'22'.repeat(20)}`;

function encode(input, values) {
  if (input.type.endsWith('[]')) return [];
  if (input.type === 'tuple') return input.components.map((c) => encode(c, {}));
  return (
    values[input.name] ??
    (input.type === 'address' ? addr(9) : input.type === 'bytes32' ? word(0) : input.type === 'bool' ? false : 0n)
  );
}

export function groups() {
  return registry.pairs.map(({ protocol, variant, chain, handlers }, i) => {
    const pair = `${protocol}/${variant.name}`;
    const singleton = Boolean(variant.sources.PoolManager);
    const emitter = variant.deployments
      .find((d) => d.chain === chain.id && d.role === (singleton ? 'PoolManager' : 'Factory'))
      .address.toLowerCase();
    const child = addr(100 + i);
    const hooks = addr(0);
    const parameters = word(60n << 16n);
    const id = keccak256(
      encodeAbiParameters(parseAbiParameters('address,address,address,address,uint24,bytes32'), [
        token0,
        token1,
        hooks,
        emitter,
        3000,
        parameters,
      ]),
    );
    const pool = singleton ? `${emitter}:${id}` : child;
    const decode = createDecoder(pair, new Map(Object.entries(variant.sources)));
    const batch = createBatchContext(chain.id, new Map());
    const logs = [];
    for (const [handler, run] of handlers) {
      const [source, name] = handler.split(':');
      if (name === 'Swap') continue;
      const event = variant.sources[source].abi.find((e) => e.type === 'event' && e.name === name);
      const values = {
        token0,
        token1,
        tokenX: token0,
        tokenY: token1,
        currency0: token0,
        currency1: token1,
        pair: child,
        pool: child,
        LBPair: child,
        poolAddress: child,
        id,
        hooks,
        parameters,
        fee: 3000,
        tickSpacing: 60,
        tickLower: -60,
        tickUpper: 60,
        tick: 0,
        sqrtPriceX96: 1n << 96n,
        amount: name === 'Burn' ? 7n : 35n,
        liquidityDelta: 22n,
        stable: true,
        reserve0: 991n,
        reserve1: 751n,
        activeId: 8388609,
        binStep: 10n,
      };
      const topics = [toEventSelector(event)],
        params = [],
        args = [];
      for (const input of event.inputs) {
        const value = encode(input, values);
        if (input.indexed) topics.push(encodeAbiParameters([input], [value]));
        else {
          params.push(input);
          args.push(value);
        }
      }
      const address = source === 'Factory' || singleton ? emitter : child;
      const log = {
        address,
        topics,
        data: encodeAbiParameters(params, args),
        blockHash: word(1),
        transactionHash: word(2),
        blockNumber: toHex(i + 1),
        transactionIndex: '0x0',
        logIndex: toHex(logs.length),
      };
      const decoded = decode(log, source, 1700000000000 + i * 1000);
      if (!decoded.args || decoded.key !== handler) throw Error(`${pair} ${handler} failed to decode`);
      dispatch([decoded], () => ({ pool, handler: run }), batch);
      const { touched, liquidity, registered, reserves } = batch.output();
      if (!touched.has(pool)) throw Error(`${pair} ${handler} did not touch pool`);
      logs.push({
        handler,
        address,
        topics,
        data: log.data,
        draft: structuredClone(touched.get(pool).draft),
        liquidity: liquidity.map((l) => [l.tickLower, l.tickUpper, l.liquidityDelta]),
        reserves: reserves.map((r) => [r.reserve0, r.reserve1]),
        info: registered[0]?.info,
      });
    }
    const family = variant.family === 'singleton' ? 'tick' : variant.family;
    if (batch.output().registered.length !== 1) throw Error(`missing registration for ${pair}`);
    return { chain: chain.id, pair, emitter, pool, family, singleton, logs, output: batch.output() };
  });
}
