import { dueKey, type InvictusEnv } from '@invictus/contracts/internal';
import type { LivePort } from './port.ts';
import { DUE_DONE } from './scripts/due-done.ts';
import { DUE_MARK } from './scripts/due-mark.ts';
import { DUE_TAKE } from './scripts/due-take.ts';

export type Due = Readonly<{ member: string; deadline: number }>;

/** Marks members due at their deadlines; a member already due earlier keeps the earlier deadline. */
export async function markDue(port: LivePort, env: InvictusEnv, chain: string, due: readonly Due[]): Promise<number> {
  if (due.length === 0) return 0;
  for (const { deadline } of due)
    if (!Number.isSafeInteger(deadline)) throw new RangeError('a deadline is whole milliseconds');
  const args = due.flatMap(({ member, deadline }) => [String(deadline), member]);
  return (await port.run(DUE_MARK, [dueKey(env, chain)], args)) as number;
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

/** Removes the taken members whose deadline is unchanged; one marked again meanwhile stays. */
export async function doneDue(port: LivePort, env: InvictusEnv, chain: string, taken: readonly Due[]): Promise<number> {
  if (taken.length === 0) return 0;
  const args = taken.flatMap(({ member, deadline }) => [member, String(deadline)]);
  return (await port.run(DUE_DONE, [dueKey(env, chain)], args)) as number;
}
