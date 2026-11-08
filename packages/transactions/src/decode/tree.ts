import type { Call, Decoded, Hex, Leaf, Refusal } from './call.ts';
import type { Registry } from './registry.ts';

export type DecodeLimits = Readonly<{
  /** How many wrappers deep a call may sit. */
  maxDepth: number;
  /** How many calls, wrappers included, one tree may hold. */
  maxCalls: number;
  /** Cumulative calldata bytes inspected and wrapper bytes materialized, including repeated references. */
  maxDecodedBytes?: number;
}>;

export const defaultLimits = { maxDepth: 4, maxCalls: 64, maxDecodedBytes: 1_048_576 } as const satisfies DecodeLimits;

/**
 * Decodes the calls of a transaction down to their leaves. Every call must target a contract of the registry and name a
 * function of its entry; a wrapper is replaced by the calls it makes, to the same rules, until every call is a leaf. A
 * call that cannot be decoded to the end, a wrapper sent with native value, a tree past its limits, an unknown target
 * or an unknown function refuses the whole transaction: a payload that cannot be read in full is never accepted in
 * part. O(n + b) in calls and cumulative decoded bytes, bounded by the supplied limits.
 */
export function decodeCalls(
  registry: Registry,
  chain: string,
  calls: readonly Call[],
  limits: DecodeLimits = defaultLimits,
): Decoded {
  const leaves: Leaf[] = [];
  let seen = 0;
  let remainingBytes = limits.maxDecodedBytes ?? defaultLimits.maxDecodedBytes;
  if (
    !Number.isSafeInteger(limits.maxCalls) ||
    limits.maxCalls < 0 ||
    !Number.isSafeInteger(limits.maxDepth) ||
    limits.maxDepth < 0 ||
    !Number.isSafeInteger(remainingBytes) ||
    remainingBytes < 0
  )
    throw new RangeError('invalid decode limits');
  const chargeBytes = (bytes: number) => {
    if (bytes > remainingBytes) return false;
    remainingBytes -= bytes;
    return true;
  };
  const refuse = (reason: Refusal['reason'], path: readonly number[]): Decoded => ({
    ok: false,
    refusal: { reason, path },
  });

  const visit = (level: readonly Call[], path: readonly number[], depth: number): Decoded | undefined => {
    for (const [index, call] of level.entries()) {
      const here = [...path, index];
      if (++seen > limits.maxCalls) return refuse('too-many-calls', here);
      const contract = registry.contract(chain, call.to);
      if (!contract) return refuse('unknown-target', here);
      if (!chargeBytes((call.data.length - 2) / 2)) return refuse('too-many-bytes', here);
      if (!/^0x[0-9a-fA-F]{8}([0-9a-fA-F]{2})*$/.test(call.data)) return refuse('undecodable', here);
      const selector = call.data.slice(0, 10).toLowerCase() as Hex;
      const entry = Object.hasOwn(contract.selectors, selector) ? contract.selectors[selector] : undefined;
      if (!entry) return refuse('unknown-selector', here);
      if (entry.kind === 'wrapper') {
        // A leaf carries only its own value, so a wrapper's would go unseen: refuse it until a wrapper's value is decoded.
        if (call.value !== 0n) return refuse('wrapper-value', here);
        if (depth + 1 > limits.maxDepth) return refuse('too-deep', here);
        let inner: readonly Call[];
        const exceeded = new Error('decode budget exceeded');
        let reason: Refusal['reason'] = 'undecodable';
        try {
          inner = entry.unwrap(call.data, call, {
            checkCalls: (count) => {
              if (count > limits.maxCalls - seen) {
                reason = 'too-many-calls';
                throw exceeded;
              }
            },
            chargeBytes: (bytes) => {
              if (!chargeBytes(bytes)) {
                reason = 'too-many-bytes';
                throw exceeded;
              }
            },
          });
        } catch (error) {
          return refuse(error === exceeded ? reason : 'undecodable', here);
        }
        const failed = visit(inner, here, depth + 1);
        if (failed) return failed;
        continue;
      }
      let args: unknown;
      try {
        args = entry.decode(call.data);
      } catch {
        return refuse('undecodable', here);
      }
      leaves.push({
        chain,
        to: call.to.toLowerCase() as Hex,
        selector,
        name: entry.name,
        args,
        value: call.value,
        path: here,
      });
    }
    return undefined;
  };

  return visit(calls, [], 0) ?? { ok: true, leaves };
}
