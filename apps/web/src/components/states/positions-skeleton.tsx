import { Skeleton } from '@/components/ui/skeleton';

const ROWS = ['one', 'two', 'three', 'four', 'five'];
const AREAS = ['position', 'fees'];

export function PositionsSkeleton() {
  return (
    <div aria-hidden className="w-full">
      <div
        data-head
        className="position-columns hidden h-10 items-center gap-x-6 border-line border-b px-5 text-fg-dim text-meta lg:grid"
      >
        <span data-area="pool">Pool</span>
        <span data-area="status">Status</span>
        <span data-area="age">Age</span>
        <span data-area="range" className="hidden xl:block">
          Range
        </span>
        <span data-area="shape" className="hidden xl:block">
          Shape
        </span>
        <span data-area="position">Position</span>
        <span data-area="fees">Fees</span>
        <span data-area="actions" />
      </div>
      {ROWS.map((row) => (
        <div key={row} className="position-columns grid items-center gap-x-6 border-line-soft border-b px-5 py-4">
          <div data-area="pool" className="flex min-w-0 items-center gap-3">
            <div className="flex">
              <Skeleton circle className="size-8" />
              <Skeleton circle className="-ml-2.5 size-8" />
            </div>
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
          <div data-area="status">
            <Skeleton className="h-6 w-24" />
          </div>
          <div data-area="age">
            <Skeleton className="h-4 w-16" />
          </div>
          <div data-area="range" className="flex h-12 min-w-0 flex-col gap-2">
            <Skeleton className="h-7 w-full" />
            <div className="flex justify-between">
              <Skeleton className="h-3 w-12" />
              <Skeleton className="h-3 w-12" />
            </div>
          </div>
          <div data-area="shape" className="flex min-w-0 flex-col gap-2">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-3 w-14" />
          </div>
          {AREAS.map((area) => (
            <div key={area} data-area={area} className="flex min-w-0 flex-col gap-2">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-0.75 w-full" />
              <div className="flex justify-between">
                <Skeleton className="h-4 w-12" />
                <Skeleton className="h-4 w-12" />
              </div>
            </div>
          ))}
          <div data-area="actions" className="flex justify-end gap-1.5">
            {['rebalance', 'add', 'claim', 'close'].map((action) => (
              <Skeleton key={action} className="size-9" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function PoolValue({ withApr = false }: { withApr?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap gap-x-2">
        <Skeleton className="h-lh w-14" />
        <Skeleton className={`h-lh text-meta ${withApr ? 'w-16' : 'w-10'}`} />
      </div>
      <Skeleton className="h-0.75 w-full" />
      <div className="flex flex-wrap justify-between gap-x-2 text-meta">
        <Skeleton className="h-lh w-20" />
        <Skeleton className="h-lh w-20" />
      </div>
    </div>
  );
}

export function PoolPositionsSkeleton({
  mobile = false,
  fullRange = false,
}: {
  mobile?: boolean;
  fullRange?: boolean;
}) {
  return mobile ? (
    <div aria-hidden className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {ROWS.slice(0, 2).map((row) => (
        <div key={row} className="flex flex-col gap-4 rounded-panel bg-panel p-4 inset-ring inset-ring-line">
          <div className="flex justify-between">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-20" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            {['Value', 'Unclaimed fees'].map((label) => (
              <div key={label} className="flex min-w-0 flex-col gap-1 last:text-right">
                <span className="text-fg-dim text-meta">{label}</span>
                <PoolValue withApr={fullRange && label === 'Unclaimed fees'} />
              </div>
            ))}
          </div>
          <div className="flex h-12 flex-col gap-2">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-3 w-full" />
          </div>
          <div className="flex items-center justify-between gap-3 text-fg-dim text-meta">
            Shape
            <div className="flex w-36 flex-col items-end gap-1.5">
              {fullRange ? null : <Skeleton className="h-6 w-full" />}
              <Skeleton className="h-lh w-14" />
            </div>
          </div>
        </div>
      ))}
    </div>
  ) : (
    <table aria-hidden className="w-full table-fixed border-collapse">
      <thead>
        <tr>
          {['Range', 'Value', 'Fees'].map((label) => (
            <th
              key={label}
              className="sticky top-0 h-9 border-line-soft border-b bg-panel px-3 text-left font-normal text-fg-dim text-meta"
            >
              <div className="flex items-center justify-between gap-2">
                {label}
                {label === 'Fees' ? <Skeleton className="h-6 w-18" /> : null}
              </div>
            </th>
          ))}
        </tr>
      </thead>
      {ROWS.slice(0, 3).map((row) => (
        <tbody key={row} className="border-line-soft border-b last:border-b-0">
          <tr>
            <td colSpan={3} className="px-3 pt-3">
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-5 w-24" />
                <div className="flex gap-1.5">
                  {fullRange ? null : <Skeleton className="size-9" circle />}
                  {['add', 'claim', 'close', 'alert'].map((action) => (
                    <Skeleton key={action} className="size-9" circle />
                  ))}
                </div>
              </div>
            </td>
          </tr>
          <tr>
            <td className="px-3 pt-4 pb-3 align-top">
              <div className="flex h-12 flex-col justify-between">
                <Skeleton className="h-7 w-full" />
                <Skeleton className="h-3 w-full" />
              </div>
            </td>
            {['value', 'fees'].map((area) => (
              <td key={area} className="px-3 pt-4 pb-3 align-top">
                <PoolValue withApr={fullRange && area === 'fees'} />
              </td>
            ))}
          </tr>
        </tbody>
      ))}
    </table>
  );
}
