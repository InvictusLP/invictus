export const PROTOCOL_VERSIONS = Object.freeze({
  uniswap: Object.freeze(['v2', 'v3', 'v4'] as const),
  pancake: Object.freeze(['v3', 'infinity-cl', 'infinity-bin'] as const),
  aerodrome: Object.freeze(['v2', 'slipstream'] as const),
  ramses: Object.freeze(['v3', 'dlmm'] as const),
  meteora: Object.freeze(['dlmm', 'damm-v2'] as const),
  raydium: Object.freeze(['clmm', 'cpmm'] as const),
});
export type ProtocolIdentityInput = {
  [P in keyof typeof PROTOCOL_VERSIONS]: { protocol: P; version: (typeof PROTOCOL_VERSIONS)[P][number] };
}[keyof typeof PROTOCOL_VERSIONS];
declare const protocolBrand: unique symbol;
export type ProtocolIdentity = Readonly<ProtocolIdentityInput & { [protocolBrand]: true }>;

export function createProtocolIdentity(input: ProtocolIdentityInput): ProtocolIdentity {
  if (
    typeof input !== 'object' ||
    input === null ||
    typeof input.protocol !== 'string' ||
    !Object.hasOwn(PROTOCOL_VERSIONS, input.protocol)
  )
    throw new TypeError('Unknown protocol');
  const versions: readonly string[] = PROTOCOL_VERSIONS[input.protocol];
  if (typeof input.version !== 'string' || !versions.includes(input.version))
    throw new TypeError('Unknown protocol version');
  return Object.freeze({ protocol: input.protocol, version: input.version }) as ProtocolIdentity;
}

export function protocolIdentitiesEqual(left: ProtocolIdentity, right: ProtocolIdentity): boolean {
  return left.protocol === right.protocol && left.version === right.version;
}
