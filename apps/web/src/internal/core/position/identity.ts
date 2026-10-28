import { accountText, nonzeroAddress } from '../chain/index.ts';
import { createPoolIdentity, type PoolIdentity, poolIdentitiesEqual } from '../pool/index.ts';

function saltHex(value: string): string {
  if (typeof value !== 'string' || value.trim() !== value || !/^0x[0-9a-fA-F]{64}$/.test(value))
    throw new TypeError('Invalid position salt');
  return value.toLowerCase();
}

function nonnegativeInteger(value: bigint): bigint {
  if (typeof value !== 'bigint' || value < 0n) throw new TypeError('Expected nonnegative bigint');
  return value;
}

export type PositionIdentityInput = { pool: PoolIdentity } & (
  | { kind: 'nft'; manager: string; tokenId: bigint }
  | { kind: 'tick-range'; manager: string; owner: string; tickLower: bigint; tickUpper: bigint; salt: string }
  | { kind: 'bin-pair'; owner: string; binId: bigint; salt?: never }
  | { kind: 'bin-singleton'; manager: string; owner: string; binId: bigint; salt: string }
  | { kind: 'account'; account: string }
);
declare const positionBrand: unique symbol;
export type PositionIdentity = Readonly<PositionIdentityInput & { [positionBrand]: true }>;

export function createPositionIdentity(input: PositionIdentityInput): PositionIdentity {
  if (typeof input !== 'object' || input === null) throw new TypeError('Invalid position identity');
  const pool = createPoolIdentity(input.pool);
  if (input.kind === 'account') {
    if (pool.poolKey.kind !== 'account') throw new TypeError('Position account requires a Solana pool');
    return Object.freeze({ kind: input.kind, pool, account: accountText(input.account) }) as PositionIdentity;
  }
  if (!pool.chain.startsWith('eip155:')) throw new TypeError('EVM position requires an EVM pool');
  switch (input.kind) {
    case 'nft':
      return Object.freeze({
        kind: input.kind,
        pool,
        manager: nonzeroAddress(input.manager),
        tokenId: nonnegativeInteger(input.tokenId),
      }) as PositionIdentity;
    case 'tick-range': {
      if (pool.poolKey.kind !== 'id') throw new TypeError('Tick range requires a singleton pool');
      if (
        typeof input.tickLower !== 'bigint' ||
        typeof input.tickUpper !== 'bigint' ||
        input.tickLower >= input.tickUpper
      )
        throw new TypeError('Invalid tick range');
      return Object.freeze({
        kind: input.kind,
        pool,
        manager: nonzeroAddress(input.manager),
        owner: nonzeroAddress(input.owner),
        tickLower: input.tickLower,
        tickUpper: input.tickUpper,
        salt: saltHex(input.salt),
      }) as PositionIdentity;
    }
    case 'bin-pair':
      if (pool.poolKey.kind !== 'address' || 'salt' in input)
        throw new TypeError('Pair bin requires an address pool without salt');
      return Object.freeze({
        kind: input.kind,
        pool,
        owner: nonzeroAddress(input.owner),
        binId: nonnegativeInteger(input.binId),
      }) as PositionIdentity;
    case 'bin-singleton':
      if (pool.poolKey.kind !== 'id') throw new TypeError('Singleton bin requires a pool id');
      return Object.freeze({
        kind: input.kind,
        pool,
        manager: nonzeroAddress(input.manager),
        owner: nonzeroAddress(input.owner),
        binId: nonnegativeInteger(input.binId),
        salt: saltHex(input.salt),
      }) as PositionIdentity;
    default:
      throw new TypeError('Unknown position kind');
  }
}

export function positionIdentitiesEqual(left: PositionIdentity, right: PositionIdentity): boolean {
  if (!poolIdentitiesEqual(left.pool, right.pool)) return false;
  switch (left.kind) {
    case 'nft':
      return right.kind === 'nft' && left.manager === right.manager && left.tokenId === right.tokenId;
    case 'tick-range':
      return (
        right.kind === 'tick-range' &&
        left.manager === right.manager &&
        left.owner === right.owner &&
        left.tickLower === right.tickLower &&
        left.tickUpper === right.tickUpper &&
        left.salt === right.salt
      );
    case 'bin-pair':
      return right.kind === 'bin-pair' && left.owner === right.owner && left.binId === right.binId;
    case 'bin-singleton':
      return (
        right.kind === 'bin-singleton' &&
        left.manager === right.manager &&
        left.owner === right.owner &&
        left.binId === right.binId &&
        left.salt === right.salt
      );
    case 'account':
      return right.kind === 'account' && left.account === right.account;
  }
}
