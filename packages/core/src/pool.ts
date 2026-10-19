// ADR-0045: a pool is named by chain, protocol, variant, deployment address and pool key.
import { type EvmAddress, parseEvmAddress, parseSolanaAddress, type SolanaAddress } from './address.ts';
import { type ChainId, chainNamespace, parseChainId } from './chain.ts';

export interface PoolId {
  readonly chain: ChainId;
  /** e.g. `uniswap` */
  readonly protocol: string;
  /** e.g. `v3`, `v4` */
  readonly variant: string;
  /** The factory or pool manager the pool belongs to. */
  readonly deployment: EvmAddress | SolanaAddress;
  /** The pool's address, or its 32-byte id where pools have no address (Uniswap v4). */
  readonly key: string;
}

const SLUG = /^[a-z0-9-]+$/;
const BYTES32 = /^0x[0-9a-f]{64}$/;

function parseAddressFor(chain: ChainId, text: string): EvmAddress | SolanaAddress {
  return chainNamespace(chain) === 'solana' ? parseSolanaAddress(text) : parseEvmAddress(text);
}

function parseKey(chain: ChainId, text: string): string {
  const lower = text.toLowerCase();
  if (chainNamespace(chain) !== 'solana' && BYTES32.test(lower)) return lower;
  return parseAddressFor(chain, text);
}

export function poolId(parts: {
  chain: string;
  protocol: string;
  variant: string;
  deployment: string;
  key: string;
}): PoolId {
  const chain = parseChainId(parts.chain);
  if (!SLUG.test(parts.protocol) || !SLUG.test(parts.variant)) {
    throw new SyntaxError(`protocol and variant are lowercase slugs: ${parts.protocol}/${parts.variant}`);
  }
  return {
    chain,
    protocol: parts.protocol,
    variant: parts.variant,
    deployment: parseAddressFor(chain, parts.deployment),
    key: parseKey(chain, parts.key),
  };
}

/** A stable text form for URLs, topics and cache keys: `chain/protocol/variant/deployment/key`. */
export function formatPoolId(pool: PoolId): string {
  return [pool.chain, pool.protocol, pool.variant, pool.deployment, pool.key].join('/');
}

export function parsePoolId(text: string): PoolId {
  const parts = text.split('/');
  if (parts.length !== 5) throw new SyntaxError(`not a pool id: ${JSON.stringify(text)}`);
  const [chain = '', protocol = '', variant = '', deployment = '', key = ''] = parts;
  return poolId({ chain, protocol, variant, deployment, key });
}
