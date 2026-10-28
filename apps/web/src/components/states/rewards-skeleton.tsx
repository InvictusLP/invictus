import { HeroDots } from '@/components/ui/hero-dots';
import { Pill } from '@/components/ui/pill';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, ColumnHead, Row, SectionTitle } from '@/features/rewards/components/card';

const ROWS = ['one', 'two', 'three', 'four', 'five', 'six'];
function TablePlaceholder({ headings, rows = 6 }: { headings: string[]; rows?: number }) {
  return (
    <div className="overflow-x-auto px-1 pb-2">
      <table className="w-full min-w-150 border-collapse">
        <thead>
          <tr>
            {headings.map((title) => (
              <ColumnHead key={title}>{title}</ColumnHead>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.slice(0, rows).map((row) => (
            <tr key={row} className="h-14">
              {headings.map((title) => (
                <td key={title} className="px-4">
                  <Skeleton className="h-4 w-16" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function StandingPlaceholder({ leaderboard = false }: { leaderboard?: boolean }) {
  if (leaderboard)
    return (
      <section className="relative isolate -mx-4 flex flex-col items-center gap-3 px-4 py-4 text-center">
        <HeroDots />
        <Skeleton className="size-30" />
        <h2 className="relative font-semibold text-num text-white">
          <span className="invisible">Your rank</span>
          <Skeleton className="absolute inset-0" />
        </h2>
        <Pill size="lg">
          <Skeleton className="h-5 w-24" />
        </Pill>
        <div className="flex h-8 items-center gap-2">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-8 w-18" />
        </div>
      </section>
    );
  return (
    <section className="flex flex-col gap-5">
      <div className="relative -mx-4 flex flex-col items-center gap-1 px-4 py-4 text-center">
        <Skeleton className="size-30" />
        <Skeleton className="mt-2 h-5 w-28" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-5 w-32" />
        <Skeleton className="mt-0.5 h-4 w-28" />
      </div>
      {!leaderboard ? (
        <>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex gap-6">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-8 w-32" />
            </div>
            <Skeleton className="h-10 w-48" />
          </div>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-1.5 w-full" />
          </div>
        </>
      ) : null}
    </section>
  );
}
export function RewardsSkeleton({ view = 'profile' }: { view?: 'profile' | 'leaderboard' | 'benefits' }) {
  if (view === 'benefits')
    return (
      <div aria-hidden className="flex flex-col gap-4">
        <Card title="Tiers">
          <TablePlaceholder headings={['Tier', 'Volume', 'Swap fee', 'Cashback', 'Platform fee', 'Points']} />
        </Card>
        <div className="grid gap-4 lg:grid-cols-2">
          {['Points', 'Referral share'].map((title) => (
            <Card key={title} title={title}>
              {ROWS.slice(0, 4).map((row) => (
                <Row key={row} label={<Skeleton className="h-4 w-28" />}>
                  <Skeleton className="h-6 w-16" />
                </Row>
              ))}
            </Card>
          ))}
        </div>
      </div>
    );
  return (
    <div aria-hidden className="flex flex-col gap-9">
      <StandingPlaceholder leaderboard={view === 'leaderboard'} />
      {view === 'leaderboard' ? (
        <Card title="Top 100">
          <TablePlaceholder headings={['Rank', 'User ID', 'Total points', 'Trading', 'Referrals']} />
        </Card>
      ) : (
        <>
          <section className="flex flex-col gap-4">
            <SectionTitle>Claim</SectionTitle>
            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Your tier">
                {['Swap fee', 'Cashback', 'Platform fee', 'Points'].map((label) => (
                  <Row key={label} label={label}>
                    <Skeleton className="h-6 w-16" />
                  </Row>
                ))}
              </Card>
              <Card title="Claim">
                {['Cashback', 'Referral', 'Total'].map((label) => (
                  <Row key={label} label={label}>
                    <Skeleton className="h-6 w-20" />
                  </Row>
                ))}
                <div className="p-4">
                  <Skeleton className="h-10 w-full" />
                </div>
              </Card>
              <Card title="Quests">
                {ROWS.slice(0, 4).map((row) => (
                  <Row key={row} label={<Skeleton className="h-4 w-28" />} under={<Skeleton className="h-3 w-20" />}>
                    <Skeleton className="h-6 w-16" />
                  </Row>
                ))}
              </Card>
            </div>
          </section>
          <section className="flex flex-col gap-4">
            <SectionTitle>Activity</SectionTitle>
            <Card title="Referrals">
              <TablePlaceholder headings={['User ID', 'Volume', 'Earned']} rows={4} />
            </Card>
          </section>
          <p className="text-center text-fg-dim text-meta">Points have no money value and are not a token.</p>
        </>
      )}
    </div>
  );
}
