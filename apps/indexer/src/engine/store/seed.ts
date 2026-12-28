import { type ChainId, slugOf } from '@invictus/core';
import type { DB } from '@invictus/db';
import { type Kysely, sql } from 'kysely';
import type { Variant } from '../define.ts';
import type { Registry } from '../registry.ts';

/** What the database stores of a variant, from what the variant is. These are the seed's defaults; the console owns later changes. */
function shape(variant: Variant) {
  const singleton = Object.values(variant.sources).some((source) => source.poolOf !== undefined);
  const hooked = variant.family === 'singleton';
  const oracle = variant.family === 'oracle';
  const family = hooked ? 'tick' : variant.family;
  return {
    family,
    poolModel: singleton ? 'singleton' : 'contract',
    positionModel: family === 'reserve' ? 'lp_token' : family === 'bin' || oracle ? 'bin_shares' : 'nft',
    feeKind: hooked || oracle ? 'dynamic' : 'fixed',
    feesAccrue: family === 'reserve' ? 'in_reserves' : family === 'bin' || oracle ? 'in_bins' : 'claimable',
    hooked,
  };
}

type Vm = 'evm' | 'svm';
type SeedChain = Readonly<{ id: ChainId; vm: Vm; reorgWindow: number }>;
type SeedDeployment = Readonly<{
  chain: ChainId;
  vm: Vm;
  protocol: string;
  variant: string;
  source: string;
  role: 'pool_manager' | 'factory' | 'program';
  addressHex?: string;
  family: string;
  poolModel: string;
  positionModel: string;
  feeKind: string;
  feesAccrue: string;
  hooked: boolean;
}>;

export type RegistrySeed = Readonly<{ chains: readonly SeedChain[]; deployments: readonly SeedDeployment[] }>;

function evmDeployment(pair: Registry['pairs'][number]): SeedDeployment {
  const { chain, protocol, variant } = pair;
  const addresses = new Set(
    variant.deployments.filter((entry) => entry.chain === chain.id).map((entry) => entry.address.toLowerCase()),
  );
  if (addresses.size > 1)
    throw new Error(`${chain.id} ${protocol}/${variant.name}: multiple emitting addresses cannot be seeded`);
  const address = addresses.values().next().value;
  const row = shape(variant);
  return {
    ...row,
    chain: chain.id,
    vm: 'evm',
    protocol,
    variant: variant.name,
    role: row.poolModel === 'singleton' ? 'pool_manager' : 'factory',
    source: 'the indexer configuration',
    ...(address !== undefined && { addressHex: address.slice(2) }),
  };
}

/**
 * Writes the chains and deployments the configuration names. Existing rows are left to their owner.
 * Runs with the seed connection, which has writes the indexer's role cannot perform.
 */
export async function seedRegistry(db: Kysely<DB>, registry: Registry, extra?: RegistrySeed): Promise<void> {
  const chains: readonly SeedChain[] = [
    ...registry.chains.map((chain) => ({
      id: chain.id,
      vm: 'evm' as const,
      reorgWindow: chain.finality.kind === 'depth' ? chain.finality.forkBound : 1,
    })),
    ...(extra?.chains ?? []),
  ];
  const deployments = [...registry.pairs.map(evmDeployment), ...(extra?.deployments ?? [])];
  await db.transaction().execute(async (trx) => {
    // Chain numbers use max + 1; all seed runs must see the previous run's committed rows.
    await sql`SELECT pg_advisory_xact_lock(hashtext('indexer.seedRegistry'))`.execute(trx);
    for (const chain of chains) {
      const slug = slugOf(chain.id);
      if (slug === undefined) throw new Error(`${chain.id} has no public slug`);
      await sql`
        INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        SELECT (SELECT coalesce(max(chain_no), 0) + 1 FROM network.chains), ${chain.id}, ${slug}, ${chain.vm},
          ${slug}, 1, ${chain.reorgWindow}, 1000
        WHERE NOT EXISTS (SELECT 1 FROM network.chains WHERE caip2 = ${chain.id})`.execute(trx);
    }
    for (const row of deployments) {
      const { protocol, variant, vm } = row;
      await sql`INSERT INTO dex.protocols (slug, name) VALUES (${protocol}, ${protocol})
        ON CONFLICT (slug) DO NOTHING`.execute(trx);
      await sql`
        INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
        SELECT protocol_id, ${variant}, ${vm}, ${row.family}, ${row.poolModel}, ${row.positionModel}, ${row.feeKind},
          ${row.feesAccrue}, ${row.hooked}
        FROM dex.protocols WHERE slug = ${protocol}
        ON CONFLICT (protocol_id, slug) DO NOTHING`.execute(trx);
      const slug = `${protocol}-${variant}`;
      await sql`
        INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        SELECT c.chain_no, ${vm}, v.variant_id, ${slug}, ${row.source}
        FROM network.chains c, dex.variants v JOIN dex.protocols p ON p.protocol_id = v.protocol_id
        WHERE c.caip2 = ${row.chain} AND p.slug = ${protocol} AND v.slug = ${variant}
        ON CONFLICT (chain_no, variant_id, slug) DO NOTHING`.execute(trx);
      if (row.addressHex === undefined) continue;
      await sql`
        INSERT INTO dex.contracts (deployment_id, role, vm, address)
        SELECT d.deployment_id, ${row.role}, ${vm}, decode(${row.addressHex}, 'hex')
        FROM dex.deployments d JOIN network.chains c ON c.chain_no = d.chain_no
        JOIN dex.variants v ON v.variant_id = d.variant_id JOIN dex.protocols p ON p.protocol_id = v.protocol_id
        WHERE c.caip2 = ${row.chain} AND p.slug = ${protocol} AND v.slug = ${variant} AND d.slug = ${slug}
        ON CONFLICT (deployment_id, role) DO NOTHING`.execute(trx);
    }
  });
}

/**
 * Retires removed deployments and keeps their pools and history. Pass the whole configuration for the VMs in scope.
 */
export async function retireRemoved(db: Kysely<DB>, registry: Registry, extra?: RegistrySeed): Promise<number> {
  const deployments = extra?.deployments ?? [];
  const chains = [...registry.pairs.map((pair) => pair.chain.id), ...deployments.map((row) => row.chain)];
  const slugs = [
    ...registry.pairs.map((pair) => `${pair.protocol}-${pair.variant.name}`),
    ...deployments.map((row) => `${row.protocol}-${row.variant}`),
  ];
  const extraChains = extra?.chains.map((chain) => chain.id) ?? [];
  const { numAffectedRows } = await sql`
    UPDATE dex.deployments d SET status = 'retired'
    FROM network.chains c
    WHERE c.chain_no = d.chain_no AND (d.vm = 'evm' OR c.caip2 = ANY(${extraChains}::text[])) AND d.status <> 'retired'
      AND NOT EXISTS (
        SELECT 1 FROM unnest(${chains}::text[], ${slugs}::text[]) AS enabled(caip2, slug)
        WHERE enabled.caip2 = c.caip2 AND enabled.slug = d.slug)`.execute(db);
  return Number(numAffectedRows);
}
