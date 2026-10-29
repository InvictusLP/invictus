import type { RewardQuest } from '@/internal/schemas/private';
import { micro } from './tiers.ts';

// How far a quest has come (decision D58): a thin bar and the figure still to go. Exact, in millionths.

/** Done once its bonus was credited, or once the progress reached the goal. */
const doneOf = (quest: RewardQuest) => quest.completedAt !== null || micro(quest.progress) >= micro(quest.goal);

/** How full the bar of a quest is, in percent with one decimal, rounded down; 100 once it is done. */
export const questFill = (quest: RewardQuest) => {
  if (doneOf(quest)) return 100;
  const progress = micro(quest.progress);
  if (progress <= 0n) return 0;
  return Number((progress * 1000n) / micro(quest.goal)) / 10;
};

/** What is left to the goal as exact decimal text (`"95.92"`, `"3"`), or null once the quest is done. */
export const questLeft = (quest: RewardQuest) => {
  if (doneOf(quest)) return null;
  const left = micro(quest.goal) - micro(quest.progress);
  const whole = left / 1_000_000n;
  const fraction = (left % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
};
