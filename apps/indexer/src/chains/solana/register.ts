import type { SolanaAccount } from '@invictus/chains';
import { type DB, type NewPool, registerPools, type TokenStandard } from '@invictus/db';
import { base58, fromBase58, meteora, raydium } from '@invictus/protocols';
import { type Kysely, sql } from 'kysely';

/** The token programs a mint can belong to, by the standard each gives its tokens. */
const STANDARDS = new Map<string, TokenStandard>([
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'spl'],
  ['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'spl_2022'],
]);

/** A deployment's program and the labels its pools carry. */
type SolanaDeployment = Readonly<{ id: number; variantId: number; family: string; poolModel: string }>;

/** The program of each deployment, by its base58 address (case matters). */
export type SolanaDeployments = ReadonlyMap<string, SolanaDeployment>;

type Row = { address: string; id: number; variant_id: number; family: string; pool_model: string };

/** Read once at start: deployments change only by migration. */
export async function loadSolanaDeployments(db: Kysely<DB>, chainNo: number): Promise<SolanaDeployments> {
  const { rows } = await sql<Row>`
    SELECT encode(c.address, 'hex') AS address, d.deployment_id AS id, d.variant_id, v.family, v.pool_model
    FROM dex.contracts c
    JOIN dex.deployments d ON d.deployment_id = c.deployment_id
    JOIN dex.variants v ON v.variant_id = d.variant_id
    WHERE d.chain_no = ${chainNo} AND c.role = 'program'`.execute(db);
  return new Map(
    rows.map((row) => [
      base58(Buffer.from(row.address, 'hex')),
      { id: row.id, variantId: row.variant_id, family: row.family, poolModel: row.pool_model },
    ]),
  );
}

/** A pool account and the mint accounts of its two tokens, as one `getMultipleAccounts` read returned them. */
export type PoolRegistration = Readonly<{
  /** The pool's own address (base58): its reference. */
  address: string;
  pool: SolanaAccount;
  /** The two mints' accounts by address; a missing or absent one refuses the pool. */
  mints: ReadonlyMap<string, SolanaAccount | null>;
  /** The slot the accounts were read at, and when. */
  slot: number;
  observedAt: Date;
}>;

export type Refusal = Readonly<{ pool: string; reason: string }>;

/** What a pool account names of itself: its two mints and the grid its variant keeps. */
function identify(pool: SolanaAccount) {
  const { owner } = pool;
  if (owner === meteora.dlmmProgram.address) {
    const decoded = meteora.decodeLbPair(pool, owner);
    return decoded.ok
      ? { mints: [decoded.pair.tokenXMint, decoded.pair.tokenYMint], tickSpacing: null, binStep: decoded.pair.binStep }
      : undefined;
  }
  if (owner === meteora.dammV2Program.address) {
    const decoded = meteora.decodeDammPool(pool, owner);
    if (decoded.ok && decoded.pool.collectFeeMode === 2) return 'compounding-damm-v2';
    return decoded.ok
      ? { mints: [decoded.pool.tokenAMint, decoded.pool.tokenBMint], tickSpacing: null, binStep: null }
      : undefined;
  }
  const clmm = raydium.decodeClmmPool(pool, owner);
  if (clmm.ok)
    return { mints: [clmm.pool.tokenMint0, clmm.pool.tokenMint1], tickSpacing: clmm.pool.tickSpacing, binStep: null };
  const cpmm = raydium.decodeCpmmPool(pool, owner);
  return cpmm.ok
    ? { mints: [cpmm.value.token0Mint, cpmm.value.token1Mint], tickSpacing: null, binStep: null }
    : undefined;
}

/**
 * Registers Solana pools that were read: a pool is registered only when its owner is a deployment's program, its
 * account decodes, and both mints exist and belong to the Token or Token-2022 program, whose standard each token gets;
 * any other owner refuses the pool. Its fee is read at swap time (a fee set per swap), never guessed here. Registering
 * a pool again writes nothing.
 */
export async function registerSolanaPools(
  db: Kysely<DB>,
  chainNo: number,
  deployments: SolanaDeployments,
  reads: readonly PoolRegistration[],
): Promise<Readonly<{ registered: number; refused: readonly Refusal[] }>> {
  const refused: Refusal[] = [];
  const pools: NewPool[] = [];
  const keys: string[] = [];
  for (const read of reads) {
    const refuse = (reason: string) => refused.push({ pool: read.address, reason });
    const deployment = deployments.get(read.pool.owner);
    if (deployment === undefined) {
      refuse('unknown-program');
      continue;
    }
    const named = identify(read.pool);
    if (typeof named === 'string') {
      refuse(named);
      continue;
    }
    const ref = fromBase58(read.address);
    if (named === undefined || ref === undefined || ref.length !== 32) {
      refuse('undecodable');
      continue;
    }
    const [mint0, mint1] = named.mints as [string, string];
    const standard0 = STANDARDS.get(read.mints.get(mint0)?.owner ?? '');
    const standard1 = STANDARDS.get(read.mints.get(mint1)?.owner ?? '');
    const token0 = fromBase58(mint0);
    const token1 = fromBase58(mint1);
    if (standard0 === undefined || standard1 === undefined || token0 === undefined || token1 === undefined) {
      refuse('unknown-mint-owner');
      continue;
    }
    keys.push(read.address);
    pools.push({
      deploymentId: deployment.id,
      variantId: deployment.variantId,
      family: deployment.family,
      poolModel: deployment.poolModel,
      ref: Buffer.from(ref),
      token0: Buffer.from(token0),
      token1: Buffer.from(token1),
      standard0,
      standard1,
      feePpb: null,
      tickSpacing: named.tickSpacing,
      binStep: named.binStep,
      hook: null,
      block: String(read.slot),
      time: read.observedAt,
    });
  }
  const { inserted, unpairable } = await registerPools(db, chainNo, 'svm', pools);
  for (const index of unpairable) refused.push({ pool: keys[index] as string, reason: 'same_pair_member' });
  return { registered: inserted, refused };
}
