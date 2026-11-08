import { createHeaderRing, getLogsWithHeaders, readHead, readHeaderAt, type Transport } from '@invictus/chains';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { ChainSource } from './index.ts';
import { managerSource } from './source.ts';

export type BackfillSettings = Readonly<{
  blocks_per_read: number;
  tokens_per_query: number;
  header_concurrency: number;
}>;

/** The position token as the stored position names it: its number in the fewest big-endian bytes. */
export const positionRef = (tokenId: bigint): Buffer => {
  const hex = tokenId.toString(16);
  return Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, 'hex');
};

/**
 * One source per enabled chain this process has an endpoint for and where a Uniswap v3 position manager is registered
 * with the block it began at; a chain without either is left out, never guessed. Reads go on the backfill channel.
 */
export async function managerSources(options: {
  db: Kysely<DB>;
  transports: ReadonlyMap<string, Transport>;
  settings: () => BackfillSettings;
}): Promise<ChainSource[]> {
  const { rows } = await sql<{
    chain_no: number;
    caip2: string;
    variant_id: number;
    start_block: string;
    address: Buffer;
  }>`
    SELECT d.chain_no, ch.caip2, d.variant_id, c.start_block::text AS start_block, c.address
    FROM dex.contracts c
    JOIN dex.deployments d ON d.deployment_id = c.deployment_id
    JOIN dex.variants v ON v.variant_id = d.variant_id
    JOIN dex.protocols p ON p.protocol_id = v.protocol_id
    JOIN network.chains ch ON ch.chain_no = d.chain_no AND ch.enabled
    WHERE c.role = 'position_manager' AND p.slug = 'uniswap' AND v.slug = 'v3' AND c.start_block IS NOT NULL`.execute(
    options.db,
  );
  return rows.flatMap((row) => {
    const transport = options.transports.get(row.caip2);
    if (!transport) return [];
    const ring = createHeaderRing(256);
    const { blocks_per_read: blocksPerRead, tokens_per_query: tokensPerQuery } = options.settings();
    const headerAt = (block: number) => readHeaderAt(transport, 'backfill', block, ring);
    return [
      managerSource({
        chainNo: row.chain_no,
        startBlock: Number(row.start_block),
        blocksPerRead,
        tokensPerQuery,
        chain: {
          head: async () => (await readHead(transport, 'backfill', ring)).number,
          // Old blocks are not in the ring: each answer's headers are read, and its logs checked against them.
          logs: async ({ fromBlock, toBlock, topics, indexed }) =>
            (
              await getLogsWithHeaders(
                transport,
                'backfill',
                { fromBlock, toBlock, address: [`0x${row.address.toString('hex')}`], topics, indexed },
                ring,
                headerAt,
                options.settings().header_concurrency,
              )
            ).logs,
        },
        position: async (tokenId) => {
          const found = await sql<{ position_id: string; token0_id: string; token1_id: string }>`
            SELECT pos.position_id::text, pl.token0_id::text, pl.token1_id::text
            FROM market.positions pos JOIN market.pools pl ON pl.pool_id = pos.pool_id
            WHERE pos.chain_no = ${row.chain_no} AND pos.variant_id = ${row.variant_id}
              AND pos.position_ref = ${positionRef(tokenId)}`.execute(options.db);
          const position = found.rows[0];
          return (
            position && {
              positionId: position.position_id,
              token0Id: position.token0_id,
              token1Id: position.token1_id,
            }
          );
        },
        timeOf: async (block) => new Date((await headerAt(Number(block))).timestamp * 1000),
      }),
    ];
  });
}
