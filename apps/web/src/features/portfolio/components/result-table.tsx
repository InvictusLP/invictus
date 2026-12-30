'use client';

import type { Measured, ResultRow } from '@invictus/schemas';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { protocolOf, versionLabel } from '@/components/identity/registry';
import { Tag } from '@/components/ui/tag';
import { Tooltip } from '@/components/ui/tooltip';
import { ShareCard } from '@/features/share/components/share-card';
import { useCopied, useMoney } from '@/hooks';
import { copyText } from '@/lib/copy';
import { formatAge, formatAgePair, formatChange, formatFee, formatUsd, shortAddress } from '@/lib/format';
import { isExact, shownText } from '@/lib/measured';
import { type Group, usePositionReplay } from '../hooks/use-portfolio';
import { rowCard } from '../model/cards';
import { Subject, TwoLines } from './card';
import { type Column, SimpleTable } from './simple-table';
import { MeasuredResult, Usd, useHidden } from './values';

type Total = Pick<ResultRow, 'capitalUsd' | 'feesUsd' | 'realizedUsd' | 'netUsd' | 'closed' | 'wins'>;

const HEADING: Record<Group, string> = { token: 'Token', pair: 'Pair', pool: 'Pool', position: 'Position' };

/** An amount as the quieter second line of a cell, hidden with the others; a dash when it is not known. */
function Quiet({ value }: { value: Measured<string> }) {
  const { mask } = useHidden();
  const money = useMoney();
  return <>{mask(shownText(value, (text) => formatUsd(text, money)))}</>;
}
/** A percent as the second line of a cell, or a dash when it is not known. */
const change = (value: Measured<string>) => shownText(value, formatChange) ?? '—';
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/**
 * The address of a token, short, with a button before it that copies the whole of it: the button
 * stands where the other groupings show the protocol, so every row reads the same. A native asset has no address.
 */
function TokenAddress({ address }: { address: string | null }) {
  const { copied, run } = useCopied(() => (address ? copyText(address) : Promise.resolve(false)));
  if (!address) return <Tag>Native</Tag>;
  return (
    <>
      <Tooltip content={copied ? 'Copied' : 'Copy the address'}>
        <button
          type="button"
          aria-label={copied ? 'Copied' : `Copy the address ${address}`}
          onClick={(event) => {
            event.stopPropagation();
            void run();
          }}
          className="relative z-20 inline-flex size-3.5 shrink-0 items-center justify-center rounded-tag text-fg-soft transition-colors duration-200 ease-ui hover:text-white"
        >
          {copied ? <Check aria-hidden className="size-3.5 text-pos" /> : <Copy aria-hidden className="size-3.5" />}
        </button>
      </Tooltip>
      <span className="truncate">{shortAddress(address)}</span>
    </>
  );
}

/** The row's subject in the one format every grouping shares. */
function RowSubject({ row }: { row: ResultRow }) {
  const { subject } = row;
  const partial = row.partial ? <Tag>Partial</Tag> : null;
  if (subject.kind === 'token')
    return (
      <Subject
        tokens={[subject.token]}
        chains={[subject.token.chain]}
        title={subject.token.symbol}
        under={
          <>
            <TokenAddress address={subject.token.address} />
            {partial}
          </>
        }
      />
    );
  if (subject.kind === 'pair')
    return (
      <Subject
        tokens={[subject.base, subject.quote]}
        chains={subject.chains}
        title={
          <>
            {subject.base.symbol} <span className="font-medium text-fg-dim">/ {subject.quote.symbol}</span>
          </>
        }
        under={
          <>
            {plural(subject.chains.length, 'chain')}
            {partial}
          </>
        }
      />
    );
  const { pool } = subject;
  const protocol = protocolOf(pool.identity.protocol);
  const fee = isExact(pool.feePercent) ? formatFee(pool.feePercent.value) : null;
  return (
    <Subject
      tokens={[pool.base, pool.quote]}
      chains={[pool.identity.chain]}
      title={
        <>
          {pool.base.symbol} <span className="font-medium text-fg-dim">/ {pool.quote.symbol}</span>
        </>
      }
      under={
        <>
          <Logo name={protocol?.name ?? pool.identity.protocol} src={protocol?.logo ?? null} size={14} />
          {fee}
          <Tag>{versionLabel(pool.identity.variant)}</Tag>
          {partial}
        </>
      }
    />
  );
}

const columnsOf = (
  group: Group,
  total: Total | undefined,
  asOf: number,
  onShare: (open: boolean) => void,
): Column<ResultRow>[] => [
  { id: 'subject', label: HEADING[group], cell: (row) => <RowSubject row={row} />, total: 'Total' },
  {
    id: 'capital',
    label: 'Capital',
    // What went in, and under it what came out.
    cell: (row) => (
      <TwoLines under={<Quiet value={row.exitUsd} />}>
        <Usd value={row.capitalUsd} asOf={asOf} />
      </TwoLines>
    ),
    total: total ? <Usd value={total.capitalUsd} asOf={asOf} /> : null,
  },
  {
    id: 'fees',
    label: 'Fees',
    cell: (row) => (
      <TwoLines under={change(row.feesPercent)}>
        <Usd value={row.feesUsd} asOf={asOf} />
      </TwoLines>
    ),
    total: total ? <Usd value={total.feesUsd} asOf={asOf} /> : null,
  },
  // The one column that differs: a single position has a time it was held, a group of them a win rate.
  group === 'position'
    ? {
        id: 'held',
        label: 'Held',
        cell: (row) =>
          row.subject.kind === 'position' ? (
            <TwoLines under={`${formatAge(Math.max(0, asOf - row.subject.closedAt))} ago`}>
              <span className="num font-medium text-fg-strong">{formatAgePair(row.subject.heldSeconds)}</span>
            </TwoLines>
          ) : null,
      }
    : {
        id: 'wins',
        label: 'Win rate',
        cell: (row) => (
          <TwoLines under={`${row.wins} of ${row.closed}`}>
            <span className="num font-medium text-fg-strong">
              {row.closed === 0 ? '—' : `${Math.round((row.wins / row.closed) * 100)}%`}
            </span>
          </TwoLines>
        ),
        total: total ? (
          <span className="num">{total.closed === 0 ? '—' : `${Math.round((total.wins / total.closed) * 100)}%`}</span>
        ) : null,
      },
  {
    id: 'net',
    label: 'Net PnL',
    lead: true,
    // Under the result: what it is of the deposit.
    cell: (row) => (
      <TwoLines under={change(row.netPercent)}>
        <MeasuredResult value={row.netUsd} asOf={asOf} />
      </TwoLines>
    ),
    total: total ? <MeasuredResult value={total.netUsd} asOf={asOf} /> : null,
  },
  {
    id: 'share',
    label: '',
    cell: (row) => <RowShare row={row} asOf={asOf} onOpen={onShare} />,
  },
];

/** The share button of a row. A position's price is read only once its card is opened, for the replay. */
export function RowShare({ row, asOf, onOpen }: { row: ResultRow; asOf: number; onOpen?: (open: boolean) => void }) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    setOpen(next);
    onOpen?.(next);
  };
  const replay = usePositionReplay(open && row.subject.kind === 'position' ? row.subject.id : null);
  return <ShareCard compact content={rowCard(row, asOf, money, replay.data)} onOpenChange={change} />;
}

type ResultTableProps = { group: Group; rows: readonly ResultRow[]; total?: Total; asOf: number };

/**
 * Closed positions, grouped one way. Every grouping has the same columns in the same format, and every row can be
 * shared. The total under the rows is the same whichever way they are grouped; it is the API's figure and is not
 * added up here.
 */
export function ResultTable({ group, rows, total, asOf }: ResultTableProps) {
  // An open card keeps its choices when the phone is turned: the rows change their layout after it is closed.
  const [sharing, setSharing] = useState(false);
  if (rows.length === 0) return <p className="py-10 text-center text-fg-soft text-meta">No closed positions</p>;
  return (
    <SimpleTable
      aria-label={`History by ${group}`}
      columns={columnsOf(group, total, asOf, setSharing)}
      rows={rows}
      rowKey={(row) => row.key}
      total={total !== undefined}
      hold={sharing}
    />
  );
}
