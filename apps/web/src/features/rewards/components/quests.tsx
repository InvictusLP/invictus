'use client';

import { EmptyState } from '@/components/states/empty-state';
import { Pill } from '@/components/ui/pill';
import type { RewardQuest, Rewards } from '@/internal/schemas/private';
import { formatCount, formatUsdExact } from '@/lib/format';
import { questLeft } from '../model/quests';
import { Card, PointsMark, Row } from './card';

/** What is left of a quest in its own unit: `$95.92 to go`, `3 to go`. */
const leftText = (quest: RewardQuest, left: string) =>
  `${quest.unit === 'usd' ? (formatUsdExact(left) ?? left) : (formatCount(left) ?? left)} to go`;

/** The quests of the account (D58), as rows of the card: the goal, what is left, and the bonus in a pill. */
export function Quests({ data }: { data: Rewards }) {
  const open = data.quests.filter((quest) => questLeft(quest) !== null);
  const done = data.quests.filter((quest) => questLeft(quest) === null);
  return (
    <Card
      title="Quests"
      className="h-full"
      aside={
        <span className="num text-fg-dim text-meta">
          {done.length} / {data.quests.length}
        </span>
      }
    >
      {data.quests.length === 0 ? (
        <EmptyState>No quest is open</EmptyState>
      ) : (
        <div className="flex flex-col">
          {[...open, ...done].map((quest) => {
            const left = questLeft(quest);
            return (
              <Row
                key={quest.id}
                label={quest.title}
                under={left === null ? 'Done' : <span className="num">{leftText(quest, left)}</span>}
              >
                <Pill tone={left === null ? 'quiet' : 'neutral'}>
                  <PointsMark className={left === null ? 'size-3 text-fg-dim' : 'size-3'} />+
                  {formatCount(quest.bonusPoints)}
                </Pill>
              </Row>
            );
          })}
        </div>
      )}
    </Card>
  );
}
