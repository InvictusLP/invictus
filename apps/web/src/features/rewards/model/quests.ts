import type { RewardQuest } from '@invictus/contracts';
import { micro } from './tiers.ts';

// How far a quest has come (decision D58): a thin bar and the figure still to go. Exact, in millionths.

/** Done once its bonus was credited, or once the progress reached the goal. */
const doneOf = (quest: RewardQuest) => quest.completedAt !== null || micro(quest.progress) >= micro(quest.goal);

/** What is left to the goal as exact decimal text (`"95.92"`, `"3"`), or null once the quest is done. */
export const questLeft = (quest: RewardQuest) => {
  if (doneOf(quest)) return null;
  const left = micro(quest.goal) - micro(quest.progress);
  const whole = left / 1_000_000n;
  const fraction = (left % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
};
