import { Skeleton } from '@/components/ui/skeleton';

// The Trading section of the settings, as it opens: its groups and their settings (FR-092, owner 2026-10-23).
const SETTINGS = [
  { group: 'Swaps', names: ['Swap slippage', 'Max swap loss', 'Price impact limit'] },
  { group: 'Deposits and withdrawals', names: ['Slippage', 'Abort on tick drift'] },
];
export function ShellSkeleton({ account = false }: { account?: boolean }) {
  return account ? (
    <div aria-hidden className="flex flex-col">
      <div className="flex h-12 items-center gap-6 border-line border-b px-5">
        <span>Profile</span>
        <span className="text-fg-soft">Security</span>
      </div>
      {/* The profile as it opens (owner, 2026-10-24): the card of who the user is, the figures to copy, the ways in. */}
      <div className="flex flex-col gap-5 p-5">
        <div className="flex items-center gap-4 rounded-panel bg-surface p-5 inset-ring inset-ring-line">
          <Skeleton circle className="size-17" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-6 w-44" />
          </div>
        </div>
        <div className="flex flex-col gap-2">
          {['Account ID', 'Wallet'].map((label) => (
            <div
              key={label}
              className="flex flex-col gap-1 rounded-control bg-surface px-4 py-3 inset-ring inset-ring-line"
            >
              <span className="text-fg-dim text-meta">{label}</span>
              <Skeleton className="h-4 w-48" />
            </div>
          ))}
        </div>
        <Skeleton className="h-13 w-full" />
      </div>
    </div>
  ) : (
    <div aria-hidden className="flex flex-col">
      <div className="flex h-12 shrink-0 items-center gap-5 overflow-hidden border-line border-b px-5">
        {['Trading', 'Liquidity', 'Gas', 'Alerts', 'Sounds', 'Network', 'Display'].map((label) => (
          <span key={label} className="shrink-0 text-fg-soft">
            {label}
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-4 px-2 py-6">
        <div className="flex flex-col gap-1.5 px-5">
          <span className="font-semibold text-pair text-white">Trading</span>
          <p className="text-fg-soft">When a trade should go through, and when it should stop.</p>
        </div>
        {SETTINGS.map(({ group, names }) => (
          <div key={group} className="flex flex-col">
            <span className="px-5 pt-4 pb-2 font-medium text-fg-dim text-meta">{group}</span>
            <div className="divide-y divide-line-soft border-line-soft border-y">
              {names.map((label) => (
                <div key={label} className="flex min-h-18 items-center justify-between gap-4 px-5 py-4">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-white">{label}</span>
                    <Skeleton className="h-3 w-40" />
                  </div>
                  <Skeleton className="h-8.5 w-48 shrink-0" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
