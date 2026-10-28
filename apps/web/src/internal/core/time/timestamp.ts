declare const timestampBrand: unique symbol;
export type ChainTimestamp = bigint & { readonly [timestampBrand]: true };

// Preserves reported seconds; does not prove provenance or interpolate finer time.
export function createChainTimestamp(seconds: bigint): ChainTimestamp {
  if (typeof seconds !== 'bigint' || seconds < 0n) throw new TypeError('Expected nonnegative whole seconds');
  return seconds as ChainTimestamp;
}

export function chainTimestampsEqual(left: ChainTimestamp, right: ChainTimestamp): boolean {
  return left === right;
}

export function alignChainTimestamp(timestamp: ChainTimestamp, resolutionSeconds: bigint): ChainTimestamp {
  const seconds = createChainTimestamp(timestamp);
  if (typeof resolutionSeconds !== 'bigint' || resolutionSeconds <= 0n)
    throw new TypeError('Expected positive whole-second resolution');
  // Caller supplies the chain profile resolution; alignment only coarsens buckets.
  return createChainTimestamp(seconds - (seconds % resolutionSeconds));
}
