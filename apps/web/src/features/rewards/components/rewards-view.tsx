'use client';

import { Eye, EyeOff } from 'lucide-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { ViewState } from '@/features/portfolio';
import { PageBody, SubBar } from '@/features/shell';
import { useRememberTab } from '@/hooks';
import type { RewardClaim, Rewards } from '@/internal/schemas/private';
import { routes } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { useRewards } from '../hooks/use-rewards';
import { BenefitsTab } from './benefits-tab';
import { LeaderboardTab } from './leaderboard-tab';
import { ProfileTab } from './profile-tab';

const VIEWS = ['profile', 'leaderboard', 'benefits'] as const;
type View = (typeof VIEWS)[number];
const VIEW_LABEL: Record<View, string> = { profile: 'Profile', leaderboard: 'Leaderboard', benefits: 'Benefits' };
const VIEW_HINT: Record<View, string> = {
  profile: 'Your points, claim and referrals',
  leaderboard: 'The top 100 by points',
  benefits: 'What each tier gives',
};

/**
 * Rewards (decisions D52 and D58): three views in the sub bar as on every page, the view in the URL, and under it a
 * centred column of cards after the reference screens the owner gave (2026-10-15). Each view asks only for what it
 * shows.
 */
export function RewardsView() {
  const [view, setView] = useQueryState('view', parseAsStringLiteral(VIEWS).withDefault('profile'));
  useRememberTab(routes.rewards, view);
  const { density, hideBalances, set } = usePreferences();
  const query = useRewards(view !== 'leaderboard');
  // A claim made on this page, shown at once: the prototype has no API to write it to.
  const [made, setMade] = useState<RewardClaim[]>([]);
  const data: Rewards | undefined =
    query.data && made.length > 0 ? { ...query.data, claimable: { cashbackUsd: '0', referralUsd: '0' } } : query.data;
  const onClaimed = (claim: RewardClaim) => setMade((before) => [claim, ...before]);
  return (
    <Tabs value={view} onValueChange={(next) => setView(next as View)} asChild>
      <main data-density={density} className="responsive-discover flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">Rewards</h1>
        <SubBar className="mobile-discovery-nav h-auto flex-col items-stretch gap-0 overflow-visible px-3 md:h-13 md:flex-row md:items-center md:gap-4 md:px-5">
          <div className="h-12 shrink-0 md:h-13">
            <TabsList aria-label="Rewards views">
              {VIEWS.map((value) => (
                <Tooltip key={value} content={VIEW_HINT[value]} side="bottom">
                  <TabsTrigger value={value}>{VIEW_LABEL[value]}</TabsTrigger>
                </Tooltip>
              ))}
            </TabsList>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2 border-line border-t py-2 md:border-t-0 md:py-0">
            <Tooltip content={hideBalances ? 'Show balances' : 'Hide balances'}>
              <Button
                variant="icon"
                size="icon"
                aria-label="Hide balances"
                aria-pressed={hideBalances}
                onClick={() => set({ hideBalances: !hideBalances })}
              >
                {hideBalances ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </Button>
            </Tooltip>
          </div>
        </SubBar>
        <PageBody>
          <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col px-4 py-8 md:px-5">
            <TabsContent value={view} className="flex min-h-0 flex-1 flex-col">
              {view === 'leaderboard' ? (
                <LeaderboardTab />
              ) : (
                <ViewState
                  skeleton={view === 'benefits' ? 'benefits' : 'rewards'}
                  query={query}
                  name="The rewards"
                  isEmpty={() => false}
                  empty={null}
                >
                  {() =>
                    data ? (
                      view === 'benefits' ? (
                        <BenefitsTab data={data} />
                      ) : (
                        <ProfileTab data={data} onClaimed={onClaimed} />
                      )
                    ) : null
                  }
                </ViewState>
              )}
            </TabsContent>
          </div>
        </PageBody>
      </main>
    </Tabs>
  );
}
