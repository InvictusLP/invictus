import { writeFileSync } from 'node:fs';
import { ChainError } from '../../../src/errors.ts';
import { parseQuantity } from '../../../src/evm/quantity.ts';

const cases = [
  '0x0',
  '0XAbC',
  '0x1fffffffffffff',
  '0x20000000000000',
  '0xffffffffffffffff',
  '0x00',
  '0x',
  '0x+1',
  '0x-1',
  '0x1 ',
  '1',
  '0xg',
  '',
];
const results = cases.map((input) => {
  try {
    return [input, parseQuantity(input, 'log')];
  } catch (error) {
    if (!(error instanceof ChainError)) throw error;
    return [input, error.kind];
  }
});
writeFileSync(
  new URL('quantities.jsonl', import.meta.url),
  `${results.map((row) => JSON.stringify(row)).join('\n')}\n`,
);
