import { dueFailKey, dueKey, type InvictusEnv } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { DUE_DONE } from './scripts/due-done.ts';
import { DUE_FAIL } from './scripts/due-fail.ts';
import { DUE_MARK } from './scripts/due-mark.ts';
import { DUE_TAKE } from './scripts/due-take.ts';

export type Due = Readonly<{ member: string; deadline: number }>;

const chunks = <T>(items: readonly T[], size: number): T[][] => {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError('a batch holds at least one member');
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
};

/**
 * Marks members due at their deadlines; a member already due earlier keeps the earlier deadline. At most `batch`
 * members go in one script call, so no call holds Redis for long; the batch size comes from settings through the
 * caller. Each member is applied on its own, so splitting changes nothing. Returns how many were added or moved.
 */
export async function markDue(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  due: readonly Due[],
  batch: number,
): Promise<number> {
  for (const { deadline } of due)
    if (!Number.isSafeInteger(deadline)) throw new RangeError('a deadline is whole milliseconds');
  let changed = 0;
  for (const part of chunks(due, batch)) {
    const args = part.flatMap(({ member, deadline }) => [String(deadline), member]);
    changed += (await port.run(DUE_MARK, [dueKey(env, chain)], args)) as number;
  }
  return changed;
}

/** The members due by `by`, earliest first, at most `limit`; nothing is removed until `doneDue`. */
export async function takeDue(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  by: number,
  limit: number,
): Promise<Due[]> {
  const flat = (await port.run(DUE_TAKE, [dueKey(env, chain)], [String(by), String(limit)])) as string[];
  const out: Due[] = [];
  for (let i = 0; i < flat.length; i += 2)
    out.push({ member: flat[i] as string, deadline: Number.parseInt(flat[i + 1] as string, 10) });
  return out;
}

/** Removes the taken members whose deadline is unchanged; one marked again meanwhile stays. Batched like `markDue`. */
export async function doneDue(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  taken: readonly Due[],
  batch: number,
): Promise<number> {
  let removed = 0;
  for (const part of chunks(taken, batch)) {
    const args = part.flatMap(({ member, deadline }) => [member, String(deadline)]);
    removed += (await port.run(DUE_DONE, [dueKey(env, chain)], args)) as number;
  }
  return removed;
}

export type FailOutcome = 'remarked' | 'retry' | 'gave-up';

/**
 * Records a failed read of a taken member: it goes back after `baseMs` doubled per failure (at most `capMs`) until
 * `maxAttempts` failures, then leaves the queue (the caller reports it unavailable with a reason). A member marked
 * again since it was taken is left as it is.
 */
export async function failDue(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  taken: Due,
  now: number,
  backoff: { baseMs: number; capMs: number },
  maxAttempts: number,
): Promise<{ outcome: FailOutcome; attempts: number }> {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError('times are whole milliseconds');
  for (const ms of [backoff.baseMs, backoff.capMs])
    if (!Number.isSafeInteger(ms) || ms < 1) throw new RangeError('a retry delay is at least one millisecond');
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new RangeError('at least one attempt');
  const [code, attempts] = (await port.run(
    DUE_FAIL,
    [dueKey(env, chain), dueFailKey(env, chain)],
    [
      taken.member,
      String(taken.deadline),
      String(now),
      String(backoff.baseMs),
      String(backoff.capMs),
      String(maxAttempts),
    ],
  )) as [number, number];
  return { outcome: (['remarked', 'retry', 'gave-up'] as const)[code] as FailOutcome, attempts };
}

/** Forgets the failures of members that were read. */
export async function clearFails(
  port: LivePort,
  env: InvictusEnv,
  chain: string,
  members: readonly string[],
): Promise<void> {
  if (members.length > 0) await port.command(['HDEL', dueFailKey(env, chain), ...members]);
}
