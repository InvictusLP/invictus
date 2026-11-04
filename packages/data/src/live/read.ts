import { type InvictusEnv, poolKey } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { READ_FIELDS } from './scripts/read-fields.ts';

/** The stored `fields` of each pool in one call; a field a pool does not hold is null. */
export async function readPoolFields(
  port: LivePort,
  env: InvictusEnv,
  pools: readonly string[],
  fields: readonly string[],
): Promise<Map<string, (string | null)[]>> {
  if (pools.length === 0) return new Map();
  const rows = await port.run(
    READ_FIELDS,
    pools.map((pool) => poolKey(env, pool)),
    fields,
  );
  if (!Array.isArray(rows) || rows.length !== pools.length) throw new TypeError('unexpected answer to a field read');
  return new Map(
    pools.map((pool, index) => [pool, (rows[index] as unknown[]).map((v) => (typeof v === 'string' ? v : null))]),
  );
}
