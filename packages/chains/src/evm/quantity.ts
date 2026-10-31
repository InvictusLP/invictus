import { ChainError } from '../errors.ts';

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;

/** A JSON-RPC quantity (`0x…`, no leading zeros) as a safe integer; anything else is an invalid answer. */
export function parseQuantity(value: unknown, what: string): number {
  if (typeof value !== 'string' || !QUANTITY.test(value)) throw new ChainError('invalid', `${what}: not a quantity`);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new ChainError('invalid', `${what}: out of range`);
  return n;
}
