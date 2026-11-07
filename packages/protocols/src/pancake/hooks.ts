import type { Address } from 'viem';
import type { HookPermissions } from '../families/singleton/hook-flags.ts';
import { DYNAMIC_FEE_FLAG, hasRegistration, type PoolKey, registeredCallbacks } from './pool-key.ts';

export type HookVerdict =
  | Readonly<{ ok: true; hook: null }>
  | Readonly<{ ok: true; hook: Address; callbacks: HookPermissions }>
  | Readonly<{ ok: false; reason: 'hook not reviewed' | 'registration does not match the hook' }>;

/**
 * Whether a pool may be read. A pool without a hook has no callbacks and a static fee; one with a hook is let through
 * only when its address is among the reviewed hooks (`reviewed`, lower case), because a hook can move a swap's amounts,
 * take part of it and set the fee. Anything else, such as callbacks or a dynamic fee with no hook, which the manager
 * never creates, fails closed.
 */
export function reviewHook(key: PoolKey, reviewed: ReadonlySet<string>): HookVerdict {
  if (/^0x0{40}$/.test(key.hooks.toLowerCase()))
    return hasRegistration(key.parameters) || key.fee === DYNAMIC_FEE_FLAG
      ? { ok: false, reason: 'registration does not match the hook' }
      : { ok: true, hook: null };
  return reviewed.has(key.hooks.toLowerCase())
    ? { ok: true, hook: key.hooks, callbacks: registeredCallbacks(key.parameters) }
    : { ok: false, reason: 'hook not reviewed' };
}
