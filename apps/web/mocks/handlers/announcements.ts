// `GET /v1/announcements`: the launch slides of Invictus and one bar that warns of an update of the servers. The
// recordings are of this web app itself (`public/images/updates`), as the API's would be files of its own.
import { type Announcements, announcementsSchema } from '@/internal/schemas/public';
import type { MockResponse, Scenario } from './pools.ts';

const DAY = 86_400;

export const announcements = (scenario: Scenario, now: number): MockResponse => {
  if (scenario === 'error-500')
    return { status: 500, body: { error: { code: 'internal', message: 'The announcements could not be read.' } } };
  // The update is always two days ahead, at 02:00 UTC, so the bar reads the same whenever the preview is opened.
  const update = new Date((Math.floor(now / DAY) + 2) * DAY * 1000 + 2 * 3600 * 1000);
  const day = update.toISOString().slice(0, 10);
  const body: Announcements = {
    version: '2026-10-launch',
    updates: [
      {
        id: 'discover',
        title: 'Every pool, ranked',
        body: 'Discover lists the liquidity pools of seven chains with price, volume, fees and APR side by side. Sort them, filter by chain or launchpad, and switch the timeframe in one press.',
        media: {
          kind: 'video',
          url: '/images/updates/discover.mp4',
          poster: '/images/updates/discover.webp',
          alt: 'Discover, sorted and filtered',
        },
        link: null,
      },
      {
        id: 'search',
        title: 'Search anything',
        body: 'Press / and type a token, a pair or an address. Pools from every chain come up as you type, with their price and liquidity.',
        media: {
          kind: 'video',
          url: '/images/updates/search.mp4',
          poster: '/images/updates/search.webp',
          alt: 'The search finding SOL pools',
        },
        link: null,
      },
      {
        id: 'zap',
        title: 'Zap into a range',
        body: 'Open a pool and pay with one coin: Invictus swaps it into both tokens and opens your position in the range you pick, from tight to wide presets.',
        media: {
          kind: 'video',
          url: '/images/updates/zap.mp4',
          poster: '/images/updates/zap.webp',
          alt: 'A zap with a range preset on a pool',
        },
        link: null,
      },
      {
        id: 'positions',
        title: 'Every position at a glance',
        body: 'In range, near the edge or out of it: each position shows its range, its value and the fees it earned, with rebalance, add, claim and close one press away.',
        media: {
          kind: 'video',
          url: '/images/updates/positions.mp4',
          poster: '/images/updates/positions.webp',
          alt: 'The list of open positions',
        },
        link: null,
      },
      {
        id: 'portfolio',
        title: 'Your portfolio, day by day',
        body: 'Value, PnL and fees across every wallet and chain, a calendar of daily results, and performance by token, pair or pool, in dollars, rupiah or euro.',
        media: {
          kind: 'video',
          url: '/images/updates/portfolio.mp4',
          poster: '/images/updates/portfolio.webp',
          alt: 'The portfolio summary, performance and calendar',
        },
        link: null,
      },
      {
        id: 'share',
        title: 'Share your PnL',
        body: 'Turn a result into a card: pick a background, choose its figures, and save it as an image, or as a video that replays the trade.',
        media: {
          kind: 'video',
          url: '/images/updates/share.mp4',
          poster: '/images/updates/share.webp',
          alt: 'A PnL card with its backgrounds and replay',
        },
        link: null,
      },
      {
        id: 'rewards',
        title: 'Earn as you trade',
        body: 'Cashback on fees, rewards for the friends you bring, quests and tiers. Claim what you earned in one press.',
        media: {
          kind: 'video',
          url: '/images/updates/rewards.mp4',
          poster: '/images/updates/rewards.webp',
          alt: 'The rewards page',
        },
        link: null,
      },
    ],
    banners:
      scenario === 'degraded'
        ? []
        : [
            {
              id: `maintenance-${day}`,
              level: 'warning',
              message: `Server update on ${day} from 02:00 to 03:00 UTC. Deposits and zaps pause while it runs.`,
              link: null,
            },
          ],
    asOf: now,
  };
  return { status: 200, body: announcementsSchema.parse(body) };
};
