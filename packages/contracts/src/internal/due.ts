// The due queue `due:{chain}`: member `pool|group`, score = deadline in ms (algorithms.md A23).
import { z } from 'zod';
import { count } from '../common.ts';

/** What a protocol's events give for a field group (freshness.md §2). */
export const GROUP_MODES = ['exact', 'delta', 'none'] as const;
export const groupMode = /* @__PURE__ */ z.enum(GROUP_MODES);
export type GroupMode = z.infer<typeof groupMode>;

/** The field groups a read can refresh (freshness.md §2): the ones no event gives exactly. */
export const FIELD_GROUPS = ['active-liquidity', 'balances', 'depth', 'fee-growth'] as const;
export const fieldGroup = /* @__PURE__ */ z.enum(FIELD_GROUPS);
export type FieldGroup = z.infer<typeof fieldGroup>;

/** A pool in Redis keys and the due queue: opaque text without `|` or whitespace. */
export const poolId = /* @__PURE__ */ z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^|\s]+$/, 'not a pool id');

export const dueMember = /* @__PURE__ */ z.strictObject({ pool: poolId, group: fieldGroup });
export type DueMember = z.infer<typeof dueMember>;

/** The deadline: Unix time in milliseconds; a member is due when it is not in the future. */
export const deadlineMs = /* @__PURE__ */ count.meta({ description: 'A deadline in Unix milliseconds.' });

export const formatDueMember = (member: DueMember): string => `${member.pool}|${member.group}`;

/** Reads the sorted-set member back; text that is not `pool|group` is refused. */
export const parseDueMember = (text: string): DueMember => {
  const [pool, group, ...rest] = text.split('|');
  if (rest.length > 0) throw new Error('not a due member');
  return dueMember.parse({ pool, group });
};
