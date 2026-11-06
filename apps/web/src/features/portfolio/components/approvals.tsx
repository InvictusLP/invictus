'use client';

import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Tag } from '@/components/ui/tag';
import { formatMoment, shortAddress } from '@/lib/format';
import { unitsText } from '@/lib/units';
import { useApprovals } from '../hooks/use-approvals';
import { Usd, useHidden } from './values';

const VIA = { direct: 'Allowance', permit2: 'Permit2', 'spl-delegate': 'SPL delegate' } as const;

/** What may spend a wallet's tokens, the largest value at risk first; read only once the dialog is opened. */
function ApprovalList({ walletId, open }: { walletId: string; open: boolean }) {
  const approvals = useApprovals(walletId, open);
  const { mask } = useHidden();
  if (approvals.isPending) return <p className="p-6 text-fg-soft text-meta">Reading the approvals</p>;
  if (approvals.isError)
    return <p className="p-6 text-fg-soft text-meta">The approvals could not be read. Try again later.</p>;
  const { items, asOf } = approvals.data;
  if (items.length === 0) return <p className="p-6 text-fg-soft text-meta">Nothing may spend this wallet's tokens.</p>;
  return (
    <ul className="flex min-h-0 flex-col divide-y divide-line-soft overflow-y-auto">
      {items.map((item) => (
        <li
          key={`${item.chain}/${item.token.address}/${item.spender.address}/${item.via}`}
          className="flex items-center gap-3 px-5 py-3"
        >
          <ShieldAlert aria-hidden className="size-4.5 shrink-0 text-fg-soft" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-center gap-2 font-medium text-white">
              {item.token.symbol}
              <Tag>{VIA[item.via]}</Tag>
              {item.unlimited ? <Tag>Unlimited</Tag> : null}
            </span>
            <span className="truncate text-fg-soft text-meta">
              {item.spender.label ?? 'Unknown spender'} ·{' '}
              <span className="num">{shortAddress(item.spender.address)}</span>
            </span>
            <span className="num text-fg-dim text-meta">
              {item.unlimited
                ? 'No limit'
                : mask(`${unitsText(item.allowance, item.token.decimals)} ${item.token.symbol}`)}
              {item.expiresAt === null ? '' : ` · expires ${formatMoment(item.expiresAt)}`}
            </span>
          </span>
          <span className="flex flex-col items-end gap-0.5 text-meta">
            <span className="text-fg-dim">At risk</span>
            <Usd value={item.valueAtRiskUsd} asOf={asOf} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** A button on a wallet's card that opens what may spend that wallet's tokens. */
export function ApprovalsButton({ walletId, name }: { walletId: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="chip" size="sm" onClick={() => setOpen(true)}>
        Approvals
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={`Approvals on ${name}`}
          description="What may spend this wallet's tokens, the largest value at risk first"
          className="h-auto max-h-[80dvh] max-w-lg"
        >
          <ApprovalList walletId={walletId} open={open} />
        </DialogContent>
      </Dialog>
    </>
  );
}
