import { slugOf } from '@invictus/core';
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

/**
 * Writes the chains, protocols, variants, deployments and contracts the registry's enabled pairs name, so a fresh
 * database follows and registers pools. Idempotent: a row already there is left as it is (the console owns changes).
 * Rejects multiple emitting addresses per chain/variant before writing: the contract role holds one address.
 * Runs as the database owner; the indexer's own role cannot write these tables.
 */
export async function seedRegistry(db: Kysely<DB>, registry: Registry): Promise<void> {
  for (const { chain, protocol, variant } of registry.pairs) {
    const addresses = new Set(
      variant.deployments.filter((entry) => entry.chain === chain.id).map((entry) => entry.address.toLowerCase()),
    );
    if (addresses.size > 1)
      throw new Error(`${chain.id} ${protocol}/${variant.name}: multiple emitting addresses cannot be seeded`);
  }
  await db.transaction().execute(async (trx) => {
    // Chain numbers use max + 1; all seed runs must see the previous run's committed rows.
    await sql`SELECT pg_advisory_xact_lock(hashtext('indexer.seedRegistry'))`.execute(trx);
    for (const chain of registry.chains) {
      const slug = slugOf(chain.id);
      if (slug === undefined) throw new Error(`${chain.id} has no public slug`);
      const reorgWindow = chain.finality.kind === 'depth' ? chain.finality.forkBound : 1;
      await sql`
        INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        SELECT (SELECT coalesce(max(chain_no), 0) + 1 FROM network.chains), ${chain.id}, ${slug}, 'evm', ${slug}, 1,
          ${reorgWindow}, 1000
        WHERE NOT EXISTS (SELECT 1 FROM network.chains WHERE caip2 = ${chain.id})`.execute(trx);
    }
    for (const pair of registry.pairs) {
      const { variant } = pair;
      const row = shape(variant);
      await sql`INSERT INTO dex.protocols (slug, name) VALUES (${pair.protocol}, ${pair.protocol})
        ON CONFLICT (slug) DO NOTHING`.execute(trx);
      await sql`
        INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue, has_hooks)
        SELECT protocol_id, ${variant.name}, 'evm', ${row.family}, ${row.poolModel}, ${row.positionModel}, ${row.feeKind},
          ${row.feesAccrue}, ${row.hooked}
        FROM dex.protocols WHERE slug = ${pair.protocol}
        ON CONFLICT (protocol_id, slug) DO NOTHING`.execute(trx);
      const slug = `${pair.protocol}-${variant.name}`;
      await sql`
        INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source)
        SELECT c.chain_no, 'evm', v.variant_id, ${slug}, 'the indexer configuration'
        FROM network.chains c, dex.variants v JOIN dex.protocols p ON p.protocol_id = v.protocol_id
        WHERE c.caip2 = ${pair.chain.id} AND p.slug = ${pair.protocol} AND v.slug = ${variant.name}
        ON CONFLICT (chain_no, variant_id, slug) DO NOTHING`.execute(trx);
      for (const address of variant.deployments.filter((entry) => entry.chain === pair.chain.id)) {
        const role = row.poolModel === 'singleton' ? 'pool_manager' : 'factory';
        await sql`
          INSERT INTO dex.contracts (deployment_id, role, vm, address)
          SELECT d.deployment_id, ${role}, 'evm', decode(${address.address.slice(2)}, 'hex')
          FROM dex.deployments d JOIN network.chains c ON c.chain_no = d.chain_no
          JOIN dex.variants v ON v.variant_id = d.variant_id JOIN dex.protocols p ON p.protocol_id = v.protocol_id
          WHERE c.caip2 = ${pair.chain.id} AND p.slug = ${pair.protocol} AND v.slug = ${variant.name} AND d.slug = ${slug}
          ON CONFLICT (deployment_id, role) DO NOTHING`.execute(trx);
      }
    }
  });
}

/**
 * Marks `retired` every EVM deployment the registry no longer enables; nothing is deleted, so its pools and history
 * stay. Call it with the whole configuration, never with a subset of its chains. Returns how many it retired.
 */
export async function retireRemoved(db: Kysely<DB>, registry: Registry): Promise<number> {
  const chains = registry.pairs.map((pair) => pair.chain.id);
  const slugs = registry.pairs.map((pair) => `${pair.protocol}-${pair.variant.name}`);
  const { numAffectedRows } = await sql`
    UPDATE dex.deployments d SET status = 'retired'
    FROM network.chains c
    WHERE c.chain_no = d.chain_no AND d.vm = 'evm' AND d.status <> 'retired'
      AND NOT EXISTS (
        SELECT 1 FROM unnest(${chains}::text[], ${slugs}::text[]) AS enabled(caip2, slug)
        WHERE enabled.caip2 = c.caip2 AND enabled.slug = d.slug)`.execute(db);
  return Number(numAffectedRows);
}
