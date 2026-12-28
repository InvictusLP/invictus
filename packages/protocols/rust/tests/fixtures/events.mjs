import { writeFileSync } from 'node:fs';
import { encodeAbiParameters, toEventSelector, toHex } from 'viem';
import { aerodrome, metric, pancake, ramses, uniswap } from '../../../src/index.ts';

const rows = [];
function sample(input, i) {
  const t = input.type;
  if (t.endsWith('[]')) return [sample({ ...input, type: t.slice(0, -2) }, i)];
  if (t === 'tuple') return input.components.map(sample);
  if (t === 'address') return toHex(i + 1, { size: 20 });
  if (t === 'bytes32') return toHex(i + 1, { size: 32 });
  if (t === 'bool') return true;
  return BigInt(t.startsWith('int') ? -1 - i : 1 + i);
}
const compact = (hex) => BigInt.asIntN(256, BigInt(hex));
function value(x) {
  if (typeof x === 'object') return '[' + Object.values(x).map(value).join(',') + ']';
  return String(x).toLowerCase();
}
for (const [protocol, variants] of Object.entries({ uniswap, pancake, ramses, metric, aerodrome })) {
  for (const v of Object.values(variants)) {
    if (!v.decode) continue;
    for (const [contract, decode] of Object.entries(v.decode)) {
      const key = [protocol, v.name, contract].join('/');
      for (const event of v.abi[contract].filter((x) => x.type === 'event')) {
        const topics = [toEventSelector(event)];
        const params = [],
          args = [];
        event.inputs.forEach((input, i) => {
          const x = sample(input, i);
          if (input.indexed) topics.push(encodeAbiParameters([input], [x]));
          else {
            params.push(input);
            args.push(x);
          }
        });
        const data = encodeAbiParameters(params, args);
        const result = decode({ topics, data });
        if (!result.ok) throw Error(result.error.message);
        const expected = Object.entries(result.args)
          .sort()
          .map(([k, x]) => k + '=' + value(x))
          .join(';');
        const words =
          data
            .slice(2)
            .match(/.{64}/g)
            ?.map((x) => compact('0x' + x)) ?? [];
        rows.push([key, event.name, topics.slice(1).map(compact), words, expected].join('|'));
      }
    }
  }
}
writeFileSync(new URL('events.txt', import.meta.url), rows.join('\n') + '\n');
const swap = uniswap.v3.topics.swap;
const zero = toHex(0, { size: 32 });
const errors = [];
for (const [topics, data] of [
  [[], '0x'],
  [[zero], '0x'],
  [[swap], '0x'],
  [[swap, zero, zero], toHex(8388608, { size: 160 })],
  [[swap, zero, zero], toHex(BigInt.asUintN(256, -8388609n), { size: 160 })],
  [[swap, zero, zero], '0x0'],
]) {
  const r = uniswap.v3.decode.pool({ topics, data });
  if (r.ok) throw Error('unexpected success');
  errors.push([topics, data, r.error.reason].join('|'));
}
writeFileSync(new URL('errors.txt', import.meta.url), errors.join('\n') + '\n');
