import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { toRecords } from '../records.ts';
import { insertOutbox } from '../system/outbox.ts';

// Write path: the indexer registers each pool from its creation event. The pool's tokens (identity only; the worker
// fills the rest), its pair (oriented provisionally; the worker orients) and its hook are found or inserted first, then
// the pool, all keyed so that registering the same pool again writes nothing.

export type TokenStandard = 'erc20' | 'spl' | 'spl_2022';

/** A pool as its creation event announced it; addresses and ids are raw bytes. */
export type NewPool = Readonly<{
  deploymentId: number;
  variantId: number;
  family: string;
  poolModel: string;
  ref: Buffer;
  /** `null` is the chain's native asset. */
  token0: Buffer | null;
  token1: Buffer | null;
  /** The token standard of each token (`erc20` on `evm`; the mint's token program on `svm`); `null` for the native one. */
  standard0: TokenStandard | null;
  standard1: TokenStandard | null;
  /** `null` is a fee set per swap. */
  feePpb: string | null;
  /** `null` for a pool of the reserve or bin family. */
  tickSpacing: number | null;
  /** The bin family's step in basis points; `null` for the others. */
  binStep: number | null;
  /** The curve of a constant-product pool whose swaps do not follow the family's own; `null` is the family's. */
  curve?: 'stable' | null;
  hook: Readonly<{ address: Buffer; permissions: number; returnsDelta: boolean }> | null;
  block: string;
  /** The hash of that block as the chain writes it, when the registration knows one; announced with the token. */
  blockHash?: string;
  time: Date;
}>;

/** Announces each token a registration inserts for the first time: the chain, and how the chain writes an address. */
export type Announce = Readonly<{ chain: string; keyOf: (address: Buffer) => string }>;

/**
 * Registers `pools` of one chain in one transaction. A pool already registered is left as it is. Returns the number of
 * new rows and the positions (in `pools`) of the pools it could not pair: two tokens that resolve to one member (the
 * native asset and its wrapper) cannot form a pair, which needs two distinct members, so such a pool stays unregistered.
 * `tickSpacing` is the tick family's and `binStep` the bin family's; the reserve family has neither, and a family of
 * another grid registers through its own variant. With `announce`, each token this call inserts (never one already
 * stored, so a retry or a replay adds nothing) gets a `token.discovered` outbox row in the same transaction, which
 * starts the worker's enrich job, with the block hash of the pool that showed it when there is one.
 */
export const registerPools = async (
  db: Kysely<DB>,
  chainNo: number,
  vm: string,
  pools: readonly NewPool[],
  announce?: Announce,
): Promise<Readonly<{ inserted: number; unpairable: readonly number[] }>> => {
  if (pools.length === 0) return { inserted: 0, unpairable: [] };
  return db.transaction().execute(async (trx) => {
    const ends = pools.flatMap((pool) => [pool.token0, pool.token1]);
    const listed = new Map<string, TokenStandard>();
    for (const pool of pools)
      for (const [address, standard] of [
        [pool.token0, pool.standard0],
        [pool.token1, pool.standard1],
      ] as const) {
        if (address === null) continue;
        if (standard === null) throw new Error('a token with an address names its standard');
        const key = address.toString('hex');
        const previous = listed.get(key);
        if (previous !== undefined && previous !== standard)
          throw new Error('a token has conflicting standards in the batch');
        listed.set(key, standard);
      }
    const tokens = [...listed.keys()];
    const fresh = await sql<{ address: string }>`
      INSERT INTO asset.tokens (chain_no, vm, standard, address)
      SELECT ${chainNo}, ${vm}, s, decode(a, 'hex')
      FROM unnest(${tokens}::text[], ${[...listed.values()]}::text[]) AS t(a, s)
      ON CONFLICT (chain_no, address) DO NOTHING
      RETURNING encode(address, 'hex') AS address`.execute(trx);
    if (announce !== undefined && fresh.rows.length > 0) {
      const first = new Map<string, NewPool>();
      for (const pool of pools)
        for (const address of [pool.token0, pool.token1])
          if (address !== null && !first.has(address.toString('hex'))) first.set(address.toString('hex'), pool);
      await insertOutbox(
        trx,
        fresh.rows.flatMap(({ address }) => {
          const pool = first.get(address);
          if (pool === undefined) return [];
          const token = announce.keyOf(Buffer.from(address, 'hex'));
          return [
            {
              topic: 'token.discovered',
              key: `${announce.chain}/${token}`,
              payload: {
                type: 'token.discovered',
                v: 1,
                chain: announce.chain,
                token,
                block: {
                  number: Number(pool.block),
                  ...(pool.blockHash === undefined ? {} : { hash: pool.blockHash }),
                },
              },
            },
          ];
        }),
      );
    }
    // The native asset is one row per chain with no address.
    if (ends.includes(null))
      await sql`
        INSERT INTO asset.tokens (chain_no, vm, standard) VALUES (${chainNo}, ${vm}, 'native')
        ON CONFLICT (chain_no) WHERE standard = 'native' DO NOTHING`.execute(trx);
    const found = await sql<{ address: string | null; standard: string; token_id: string; member: string }>`
      SELECT encode(address, 'hex') AS address, standard, token_id::text AS token_id,
        coalesce(equivalent_id, token_id)::text AS member
      FROM asset.tokens WHERE chain_no = ${chainNo}
        AND (encode(address, 'hex') = ANY(${tokens}::text[]) OR (standard = 'native' AND ${ends.includes(null)}))`.execute(
      trx,
    );
    const byAddress = new Map(found.rows.map((row) => [row.address, row]));
    // Check after ON CONFLICT so rows inserted by a concurrent registration are checked too.
    for (const [address, standard] of listed) {
      if (byAddress.get(address)?.standard !== standard)
        throw new Error('a token does not match its registered standard');
    }
    const token = (address: Buffer | null) =>
      byAddress.get(address === null ? null : address.toString('hex')) as { token_id: string; member: string };

    // The pair is the two members in id order; the later member quotes until the worker orients the pair.
    const members = (pool: NewPool) =>
      [token(pool.token0).member, token(pool.token1).member].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
    // Two tokens that resolve to one member (a wrapper and its coin) cannot form a pair: such a pool stays out.
    const pairable = pools.map((pool) => token(pool.token0).member !== token(pool.token1).member);
    const usable = pools.filter((_, i) => pairable[i]);
    const unpairable = pairable.flatMap((ok, i) => (ok ? [] : [i]));
    if (usable.length === 0) return { inserted: 0, unpairable };
    const memberPairs = usable.map(members);
    await sql`
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
      SELECT ${chainNo}, a, b, b, 'address_order', 'low', 0
      FROM jsonb_to_recordset(${toRecords(memberPairs.map(([a, b]) => ({ a, b })))}::jsonb)
        AS m(a bigint, b bigint)
      ON CONFLICT (chain_no, token_a_id, token_b_id) DO NOTHING`.execute(trx);
    const pairs = await sql<{ pair_id: string; a: string; b: string }>`
      SELECT pair_id::text AS pair_id, token_a_id::text AS a, token_b_id::text AS b FROM market.pairs
      WHERE chain_no = ${chainNo} AND token_a_id = ANY(${memberPairs.map((m) => m[0])}::bigint[])
        AND token_b_id = ANY(${memberPairs.map((m) => m[1])}::bigint[])`.execute(trx);
    const pairOf = new Map(pairs.rows.map((row) => [`${row.a}/${row.b}`, row.pair_id]));

    const hooks = usable.flatMap((pool) =>
      pool.hook === null
        ? []
        : [
            {
              deployment_id: pool.deploymentId,
              address: pool.hook.address,
              permissions: pool.hook.permissions,
              returns_delta: pool.hook.returnsDelta,
            },
          ],
    );
    if (hooks.length > 0)
      await sql`
        INSERT INTO dex.hooks (deployment_id, address, permissions, returns_delta)
        SELECT deployment_id, address, permissions, returns_delta
        FROM jsonb_to_recordset(${toRecords(hooks)}::jsonb) AS h(deployment_id integer, address bytea, permissions integer, returns_delta boolean)
        ON CONFLICT (deployment_id, address) DO NOTHING`.execute(trx);
    const hookIds = await sql<{ deployment_id: number; address: string; hook_id: string }>`
      SELECT deployment_id, encode(address, 'hex') AS address, hook_id::text AS hook_id FROM dex.hooks
      WHERE deployment_id = ANY(${[...new Set(hooks.map((h) => h.deployment_id))]}::integer[])`.execute(trx);
    const hookOf = new Map(hookIds.rows.map((row) => [`${row.deployment_id}/${row.address}`, row.hook_id]));

    const rows = usable.map((pool, i) => {
      const [a, b] = memberPairs[i] as [string, string];
      return {
        chain_no: chainNo,
        variant_id: pool.variantId,
        family: pool.family,
        pool_model: pool.poolModel,
        deployment_id: pool.deploymentId,
        pool_ref: pool.ref,
        pair_id: pairOf.get(`${a}/${b}`),
        token0_id: token(pool.token0).token_id,
        token1_id: token(pool.token1).token_id,
        fee_kind: pool.feePpb === null ? 'dynamic' : 'fixed',
        fee_ppb: pool.feePpb,
        tick_spacing: pool.tickSpacing,
        bin_step: pool.binStep,
        curve: pool.curve ?? null,
        hook_id: pool.hook === null ? null : hookOf.get(`${pool.deploymentId}/${pool.hook.address.toString('hex')}`),
        created_block: pool.block,
        created_on_chain_at: pool.time,
      };
    });
    const inserted = await sql`
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
        token1_id, fee_kind, fee_ppb, tick_spacing, bin_step, curve, hook_id, created_block, created_on_chain_at)
      SELECT chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id, token1_id, fee_kind,
        fee_ppb, tick_spacing, bin_step, curve, hook_id, created_block, created_on_chain_at
      FROM jsonb_populate_recordset(NULL::market.pools, ${toRecords(rows)}::jsonb)
      ON CONFLICT (deployment_id, pool_ref) DO NOTHING
      RETURNING pool_id`.execute(trx);
    return { inserted: inserted.rows.length, unpairable };
  });
};

/** Deletes the chain's pools created above `block`, with their state: the reorg took their creation. */
export const deletePoolsAbove = async (db: Kysely<DB>, chainNo: number, block: bigint): Promise<void> => {
  const created = sql`(SELECT pool_id FROM market.pools WHERE chain_no = ${chainNo} AND created_block > ${block.toString()}::bigint)`;
  // The days are the worker's and cannot cascade (a hypertable with columnstore): the pool's go before the pool.
  await sql`DELETE FROM market.pool_days WHERE pool_id IN ${created}`.execute(db);
  await sql`DELETE FROM market.pool_reserves WHERE pool_id IN ${created}`.execute(db);
  await sql`DELETE FROM market.pool_depth_changes WHERE pool_id IN ${created}`.execute(db);
  await sql`DELETE FROM market.pool_depth WHERE pool_id IN ${created}`.execute(db);
  await sql`
    DELETE FROM market.pool_state WHERE pool_id IN
      (SELECT pool_id FROM market.pools WHERE chain_no = ${chainNo} AND created_block > ${block.toString()}::bigint)`.execute(
    db,
  );
  await sql`DELETE FROM market.pools WHERE chain_no = ${chainNo} AND created_block > ${block.toString()}::bigint`.execute(
    db,
  );
};
