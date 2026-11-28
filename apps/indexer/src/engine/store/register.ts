import { type ChainId, createPoolIdentity, createTokenIdentity, type PoolIdentity } from '@invictus/core';
import { type AssetRef, type CreationEvent, registerPool as checkRegistration } from '@invictus/data';
import { type DB, type NewPool, registerPools } from '@invictus/db';
import { type Currency, hookPermissions } from '@invictus/protocols';
import { type Kysely, sql } from 'kysely';
import type { Address } from 'viem';
import type { RegisteredPool } from '../indexing/context.ts';

/** A deployment's emitting contract and the labels the pool identity carries for it. */
type Deployment = Readonly<{
  id: number;
  variantId: number;
  vm: string;
  family: string;
  poolModel: string;
  protocol: string;
  variant: string;
  slug: string;
}>;

/** The contracts that announce pools (a factory, a pool manager), by lower-case address. */
export type Deployments = ReadonlyMap<string, Deployment>;

type Row = {
  address: string;
  id: number;
  variant_id: number;
  vm: string;
  family: string;
  pool_model: string;
  protocol: string;
  variant: string;
  slug: string;
};

/** Read once at start: deployments change only by migration. */
export async function loadDeployments(db: Kysely<DB>, chainNo: number): Promise<Deployments> {
  const { rows } = await sql<Row>`
    SELECT '0x' || encode(c.address, 'hex') AS address, d.deployment_id AS id, d.variant_id, d.vm, v.family,
      v.pool_model, p.slug AS protocol, v.slug AS variant, d.slug
    FROM dex.contracts c
    JOIN dex.deployments d ON d.deployment_id = c.deployment_id
    JOIN dex.variants v ON v.variant_id = d.variant_id
    JOIN dex.protocols p ON p.protocol_id = v.protocol_id
    WHERE d.chain_no = ${chainNo} AND c.role IN ('factory', 'pool_manager')`.execute(db);
  return new Map(
    rows.map((row) => [
      row.address,
      {
        id: row.id,
        variantId: row.variant_id,
        vm: row.vm,
        family: row.family,
        poolModel: row.pool_model,
        protocol: row.protocol,
        variant: row.variant,
        slug: row.slug,
      },
    ]),
  );
}

const bytes = (hex: string): Buffer => Buffer.from(hex.slice(2), 'hex');

/** What a refused creation event gives as its reason: the registry's, or the one that stopped it earlier. */
type Refusal = Readonly<{ pool: string; reason: string }>;

/**
 * Registers the pools the batch's creation events announced, each only when its emitter is the deployment's own
 * contract and the registry accepts what the event names. A pool it refuses is returned with the reason and stays
 * unregistered, so its swaps are not stored. Registering a pool again writes nothing.
 */
export async function registerCreated(
  db: Kysely<DB>,
  chain: ChainId,
  chainNo: number,
  deployments: Deployments,
  created: readonly RegisteredPool[],
): Promise<Readonly<{ registered: number; refused: readonly Refusal[] }>> {
  const refused: Refusal[] = [];
  const pools: NewPool[] = [];
  const keys: string[] = [];
  let vm = '';
  for (const { pool: key, info, event } of created) {
    const deployment = deployments.get(event.emitter);
    if (deployment === undefined) {
      refused.push({ pool: key, reason: 'unknown_emitter' });
      continue;
    }
    if (!['tick', 'reserve', 'bin', 'oracle'].includes(deployment.family)) {
      // Registration here is the tick, reserve, bin and oracle families'; other grids register through their own variant.
      refused.push({ pool: key, reason: 'unsupported_family' });
      continue;
    }
    // A tick pool has a spacing, a bin pool a step and a reserve pool neither: the table's check would reject the row
    // otherwise.
    if (
      (deployment.family === 'tick') !== (info.tickSpacing !== null) ||
      (deployment.family === 'bin') !== (info.binStep !== undefined)
    ) {
      refused.push({ pool: key, reason: 'grid_mismatch' });
      continue;
    }
    const [protocol = '', variant = ''] = event.pair.split('/');
    const ref = deployment.poolModel === 'contract' ? key : (key.split(':')[1] as string);
    let identity: PoolIdentity;
    let tokens: CreationEvent['tokens'];
    const evm = chain as `eip155:${string}`;
    const asset = (token: Currency): AssetRef =>
      token.kind === 'native'
        ? { kind: 'native', chain }
        : createTokenIdentity({ kind: 'address', chain: evm, value: token.value });
    try {
      identity = createPoolIdentity({
        chain: evm,
        protocol,
        variant,
        deployment: deployment.slug,
        poolKey: { kind: deployment.poolModel === 'contract' ? 'address' : 'id', value: ref },
      });
      tokens = [asset(info.token0), asset(info.token1)];
    } catch (error) {
      refused.push({ pool: key, reason: error instanceof TypeError ? error.message : 'invalid' });
      continue;
    }
    const checked = checkRegistration({ chain, emitter: event.emitter, pool: identity, tokens }, (named, emitter) => {
      const owner = deployments.get(emitter);
      return owner?.slug === named.deployment && owner.protocol === named.protocol && owner.variant === named.variant;
    });
    if (!checked.ok) {
      refused.push({ pool: key, reason: checked.reason });
      continue;
    }
    vm = deployment.vm;
    keys.push(key);
    pools.push({
      deploymentId: deployment.id,
      variantId: deployment.variantId,
      family: deployment.family,
      poolModel: deployment.poolModel,
      ref: bytes(identity.poolKey.value),
      token0: addressOf(info.token0),
      token1: addressOf(info.token1),
      standard0: info.token0.kind === 'native' ? null : 'erc20',
      standard1: info.token1.kind === 'native' ? null : 'erc20',
      feePpb: info.feePpb === null ? null : info.feePpb.toString(),
      tickSpacing: info.tickSpacing,
      binStep: info.binStep ?? null,
      curve: info.extra?.curve === 'stable' ? 'stable' : null,
      hook: info.hook === undefined ? null : hookOf(info.hook),
      block: String(event.block),
      blockHash: event.blockHash,
      time: new Date(event.timeMs),
    });
  }
  const { inserted, unpairable } = await registerPools(db, chainNo, vm, pools, {
    chain,
    // An EVM chain writes a token as its lowercase 0x address, the form the enrich job reads.
    keyOf: (address) => `0x${address.toString('hex')}`,
  });
  for (const index of unpairable) refused.push({ pool: keys[index] as string, reason: 'same_pair_member' });
  return { registered: inserted, refused };
}

/** The address of a currency; `null` is the native asset, which has none. */
const addressOf = (token: Currency): Buffer | null => (token.kind === 'native' ? null : bytes(token.value));

/** A hook's callbacks are the low bits of its address. */
function hookOf(address: string): NonNullable<NewPool['hook']> {
  const flags = hookPermissions(address as Address);
  return {
    address: bytes(address),
    permissions: Number(BigInt(address) & 0x3fffn),
    returnsDelta:
      flags.beforeSwapReturnsDelta ||
      flags.afterSwapReturnsDelta ||
      flags.afterAddLiquidityReturnsDelta ||
      flags.afterRemoveLiquidityReturnsDelta,
  };
}
