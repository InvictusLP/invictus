'use client';

import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpDown,
  ArrowUpRight,
  Check,
  Copy,
  KeyRound,
  type LucideIcon,
  Merge,
  Pencil,
  Shuffle,
  Trash2,
} from 'lucide-react';
import { type CSSProperties, useMemo, useState } from 'react';
import { Group, Panel as ResizablePanel } from 'react-resizable-panels';
import { Logo } from '@/components/identity/logo';
import { CHAINS, chainOf } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { DotField } from '@/components/ui/dot-field';
import { Input } from '@/components/ui/input';
import { PANEL } from '@/components/ui/panel';
import { Pill } from '@/components/ui/pill';
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from '@/components/ui/popover';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { Tag } from '@/components/ui/tag';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { ActionDialog, type ActionSpec } from '@/features/actions';
import { useCopied, useMediaQuery, useMoney } from '@/hooks';
import type { OperationKind, WalletList } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy';
import { formatApr, formatUsd, shortAddress } from '@/lib/format';
import type { Money } from '@/lib/fx';
import { usePreferences } from '@/providers/preferences';
import { useWallets } from '../hooks/use-portfolio';
import { useWalletChain } from '../hooks/use-wallet-chain';
import {
  addProblem,
  bridgeReceivers,
  bridgeTargets,
  canAddWallet,
  familyOfChain,
  MOST_WALLETS,
  peersOf,
  recipientProblem,
  reserveOf,
  scopedWallets,
  spendable,
  timesAmount,
  type Wallet,
  worthOf,
} from '../model/wallet-rules';
import { CardHead, Subject } from './card';
import { Qr } from './qr';
import { type Column, SimpleTable } from './simple-table';
import { Usd, useHidden } from './values';
import { ViewState } from './view-state';
import { WalletImport } from './wallet-import';
import { WalletNew } from './wallet-new';

type Holding = Wallet['holdings'][number];

/**
 * An amount with its thousands separated and without the zeros that end its fraction: `6420.500000` is `6,420.5`.
 * The digits that count are all kept.
 */
const amountText = (amount: string) => {
  const [whole = '', fraction = ''] = amount.split('.');
  const kept = fraction.replace(/0+$/, '');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${kept ? `.${kept}` : ''}`;
};

// A key of the pad: a round face of the base with its icon in white, and no red (owner, 2026-10-15); pointed at, it
// lifts to the raised surface and its outline brightens.
const ACTION =
  'flex size-11 items-center justify-center rounded-full bg-surface text-white inset-ring inset-ring-line transition duration-200 ease-ui group-hover:bg-raised group-hover:inset-ring-line-hover group-active:scale-95';

const MOVES = [
  { kind: 'send', label: 'Send', icon: ArrowUpRight },
  { kind: 'transfer', label: 'Transfer', icon: ArrowLeftRight },
  { kind: 'distribute', label: 'Distribute', icon: Shuffle },
  { kind: 'bridge', label: 'Bridge', icon: ArrowUpDown },
  { kind: 'consolidate', label: 'Consolidate', icon: Merge },
] as const satisfies readonly { kind: string; label: string; icon: LucideIcon }[];
type Move = (typeof MOVES)[number]['kind'];
// Moves still being built: shown on the pad, but muted until they ship.
const MUTED: ReadonlySet<Move> = new Set(['distribute', 'bridge', 'consolidate']);

/** What the network asks for one action, in the prototype: a fixed figure of the mock. */
/**
 * What a move costs on the network is the quote's to say (a wallet quote of the backend, not built yet): until there
 * is one it reads as unavailable, never as a guessed figure.
 */
const NOT_QUOTED = 'Unavailable until quoted';
const FAMILY = { evm: 'EVM', solana: 'Solana' } as const;
const chainName = (chain: string) => chainOf(chain)?.name ?? 'an unknown chain';

/**
 * One of the five actions that move funds, for a wallet: what it asks and what it will do, held to the rules of
 * `wallet-rules` (owner, 2026-10-14). Funds move only to and from wallets of the same family, an address is checked
 * by the rules of the token's chain, and an amount is never more than can be spent. Each rule is applied twice:
 * by what a field offers, and again by `blocked`, so a value that got past a field still cannot be sent.
 */
const moveSpec = (
  kind: Move,
  wallet: Wallet,
  wallets: readonly Wallet[],
  keepReserve: boolean,
  money: Money,
): ActionSpec => {
  const peers = peersOf(wallet, wallets);
  const holding = (values: Record<string, string>) => wallet.holdings[Number(values.asset ?? 0)];
  const symbol = (values: Record<string, string>) => holding(values)?.token.symbol ?? '';
  const sum = (values: Record<string, string>) => (values.amount ? `${values.amount} ${symbol(values)}` : '');
  // A menu of the wallet's tokens, each with its logo, chain, what can be spent and its worth (owner, 2026-10-22).
  const asset = {
    id: 'asset',
    kind: 'token' as const,
    label: 'Token',
    options: wallet.holdings.map((item, index) => ({
      value: String(index),
      symbol: item.token.symbol,
      logo: item.token.logoUrl,
      chain: item.chain,
      amount: amountText(item.available),
      usd:
        item.valueUsd.status === 'ok' || item.valueUsd.status === 'stale'
          ? formatUsd(item.valueUsd.value, money)
          : null,
    })),
  };
  /** The amount field: at most what may be spent, shared out by `shares` wallets. */
  const amount = (values: Record<string, string>, label = 'Amount', shares = 1) => {
    const chosen = holding(values);
    return {
      id: 'amount',
      kind: 'amount' as const,
      label,
      unit: symbol(values),
      max: chosen ? spendable(chosen, keepReserve, shares) : '0',
      // What may be spent, which is less than the balance when gas is kept back or the amount is shared out.
      maxLabel: shares > 1 ? 'Each at most' : 'Available',
      priceUsd:
        chosen && (chosen.priceUsd.status === 'ok' || chosen.priceUsd.status === 'stale')
          ? Number(chosen.priceUsd.value)
          : null,
    };
  };
  /** The gas kept back of a native token, as a row, when there is any. */
  const reserve = (values: Record<string, string>) => {
    const chosen = holding(values);
    const kept = chosen ? reserveOf(chosen, keepReserve) : '0';
    return kept === '0' ? [] : [{ label: 'Kept for gas', value: `${kept} ${symbol(values)}` }];
  };
  const toWallet = {
    id: 'to',
    kind: 'choice' as const,
    label: 'To wallet',
    options: peers.map((item) => ({ value: item.id, label: item.name, aside: shortAddress(item.address) })),
  };
  const peer = (id: string | undefined) => peers.find((item) => item.id === id);
  const nameOf = (id: string | undefined) => peer(id)?.name ?? '';
  const network = (values: Record<string, string>) => ({
    label: 'Network',
    value: chainName(holding(values)?.chain ?? ''),
  });
  const cost = { label: 'Network cost', value: NOT_QUOTED };
  /** What a move of a token of this wallet is sent as: the wallet, and the chain of the token chosen. */
  const onWallet = (kind: OperationKind) => (values: Record<string, string>) => ({
    kind,
    subjects: [wallet.id],
    chain: holding(values)?.chain ?? null,
  });
  /** The checks every move shares: a token of this wallet is chosen. */
  const held = (values: Record<string, string>) => (holding(values) ? null : 'Choose a token this wallet holds');

  if (kind === 'send')
    return {
      title: `Send from ${wallet.name}`,
      fields: (values) => [
        asset,
        amount(values),
        {
          id: 'to',
          kind: 'address',
          label: 'Recipient',
          placeholder: familyOfChain(holding(values)?.chain ?? '') === 'solana' ? 'Solana address' : 'EVM address, 0x…',
          check: (value) => recipientProblem(value, familyOfChain(holding(values)?.chain ?? ''), wallet.address),
        },
      ],
      rows: (values) => [
        { label: 'Send', value: sum(values) },
        { label: 'To', value: values.to ? shortAddress(values.to.trim()) : '' },
        network(values),
        ...reserve(values),
        cost,
      ],
      blocked: (values) =>
        held(values) ?? recipientProblem(values.to ?? '', familyOfChain(holding(values)?.chain ?? ''), wallet.address),
      commit: () => 'Send',
      progress: (values) => `Sending ${sum(values)}`,
      done: (values) => `Sent ${sum(values)}`,
      operation: onWallet('send'),
    };
  if (kind === 'transfer')
    return {
      title: `Transfer from ${wallet.name}`,
      fields: (values) => [asset, amount(values), toWallet],
      rows: (values) => [
        { label: 'Transfer', value: sum(values) },
        { label: 'To', value: nameOf(values.to) },
        network(values),
        ...reserve(values),
        cost,
      ],
      blocked: (values) => held(values) ?? (peer(values.to) ? null : `Choose another ${FAMILY[wallet.family]} wallet`),
      commit: () => 'Transfer',
      progress: (values) => `Transferring ${sum(values)} to ${nameOf(values.to)}`,
      done: (values) => `Transferred ${sum(values)} to ${nameOf(values.to)}`,
      operation: onWallet('transfer'),
    };
  if (kind === 'distribute')
    return {
      title: `Distribute from ${wallet.name}`,
      fields: (values) => [asset, amount(values, 'Amount for each wallet', peers.length)],
      rows: (values) => [
        { label: 'Each wallet receives', value: sum(values) },
        { label: 'Wallets', value: peers.map((item) => item.name).join(', ') },
        {
          label: 'Total',
          value: values.amount ? `${timesAmount(values.amount, peers.length)} ${symbol(values)}` : '',
        },
        network(values),
        ...reserve(values),
        cost,
      ],
      blocked: (values) => held(values) ?? (peers.length > 0 ? null : `No other ${FAMILY[wallet.family]} wallet`),
      commit: () => 'Distribute',
      progress: (values) => `Distributing ${sum(values)} to ${peers.length} wallets`,
      done: (values) => `Distributed ${sum(values)} to ${peers.length} wallets`,
      operation: onWallet('distribute'),
    };
  if (kind === 'bridge') {
    const receivers = (values: Record<string, string>) =>
      values.to ? bridgeReceivers(wallet, values.to, wallets) : [];
    // Within a family the funds come back to this wallet; across families they go to a wallet of the other family.
    const receiver = (values: Record<string, string>) => {
      if (!values.to) return undefined;
      if (familyOfChain(values.to) === wallet.family) return wallet;
      // A choice left from another chain does not carry over: it must be a wallet of this chain's family.
      return receivers(values).find((item) => item.id === values.receiver) ?? receivers(values)[0];
    };
    return {
      title: `Bridge from ${wallet.name}`,
      fields: (values) => {
        const chosen = holding(values);
        const across = values.to !== undefined && familyOfChain(values.to) !== wallet.family;
        return [
          asset,
          amount(values),
          {
            id: 'to',
            kind: 'choice',
            label: 'To chain',
            // Every other chain a wallet of the account can receive on, of either family.
            options: (chosen ? bridgeTargets(chosen, CHAINS, wallets) : []).map((chain) => ({
              value: chain.caip2,
              label: chain.name,
              aside: familyOfChain(chain.caip2) === wallet.family ? 'This wallet' : 'Another wallet',
            })),
          },
          ...(across
            ? [
                {
                  id: 'receiver',
                  kind: 'choice' as const,
                  label: `To ${FAMILY[familyOfChain(values.to ?? '')]} wallet`,
                  options: receivers(values).map((item) => ({
                    value: item.id,
                    label: item.name,
                    aside: shortAddress(item.address),
                  })),
                },
              ]
            : []),
        ];
      },
      rows: (values) => [
        { label: 'Bridge', value: sum(values) },
        { label: 'From', value: chainName(holding(values)?.chain ?? '') },
        { label: 'To', value: values.to ? chainName(values.to) : '' },
        {
          label: 'Received by',
          value: receiver(values) ? `${receiver(values)?.name} · ${shortAddress(receiver(values)?.address ?? '')}` : '',
        },
        { label: 'Arrives in', value: NOT_QUOTED },
        ...reserve(values),
        cost,
      ],
      blocked: (values) => {
        const chosen = holding(values);
        if (!chosen) return held(values);
        if (!bridgeTargets(chosen, CHAINS, wallets).some((chain) => chain.caip2 === values.to))
          return 'Choose a chain a wallet of yours can receive on';
        // The receiving wallet must be of the destination chain's family.
        const to = receiver(values);
        return to && to.family === familyOfChain(values.to ?? '') ? null : 'Choose a wallet that can receive there';
      },
      commit: () => 'Bridge',
      progress: (values) => `Bridging ${sum(values)} to ${chainName(values.to ?? '')}`,
      done: (values) => `Bridged ${sum(values)} to ${chainName(values.to ?? '')}`,
      operation: onWallet('bridge'),
    };
  }
  return {
    title: `Consolidate into ${wallet.name}`,
    fields: () => [
      {
        id: 'from',
        kind: 'choice',
        label: 'From wallet',
        options: peers.map((item) => ({
          value: item.id,
          label: item.name,
          aside: `${item.holdings.length} ${item.holdings.length === 1 ? 'token' : 'tokens'}`,
        })),
      },
    ],
    rows: (values) => [
      { label: 'Move', value: 'Every token of the wallet' },
      { label: 'From', value: nameOf(values.from) },
      { label: 'Into', value: wallet.name },
      cost,
    ],
    blocked: (values) => (peer(values.from) ? null : `Choose another ${FAMILY[wallet.family]} wallet`),
    commit: () => 'Consolidate',
    progress: (values) => `Consolidating ${nameOf(values.from)} into ${wallet.name}`,
    done: (values) => `Consolidated ${nameOf(values.from)} into ${wallet.name}`,
    // Every token of the other wallet, on each of its chains: one batch the backend splits by chain.
    operation: (values) => ({ kind: 'consolidate', subjects: [values.from ?? '', wallet.id], chain: null }),
  };
};

/**
 * Why a move cannot start for a wallet, in words, or null when it can: there is nothing to move, no other wallet
 * of its family, or no other chain of its family to bridge to.
 */
const moveProblem = (kind: Move, wallet: Wallet, wallets: readonly Wallet[]) => {
  if (MUTED.has(kind)) return 'Coming soon';
  const peers = peersOf(wallet, wallets);
  const empty = wallet.holdings.length === 0;
  if (kind === 'consolidate') return peers.length > 0 ? null : `No other ${FAMILY[wallet.family]} wallet`;
  if (empty) return 'This wallet holds nothing to move';
  if ((kind === 'transfer' || kind === 'distribute') && peers.length === 0)
    return `No other ${FAMILY[wallet.family]} wallet`;
  if (kind === 'bridge' && !wallet.holdings.some((item) => bridgeTargets(item, CHAINS, wallets).length > 0))
    return 'No chain a wallet of yours can receive on';
  return null;
};

/**
 * Receive: the address of a wallet as a QR code and as text, with the chains it can be sent on. The address is
 * written with its ends in white, since the ends are what a person checks.
 */
function Receive({
  wallet,
  open,
  onOpenChange,
}: {
  wallet: Wallet;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { address } = wallet;
  const copied = useCopied(() => copyText(address));
  const chains = CHAINS.filter((chain) => (chain.id === 'solana') === (wallet.family === 'solana'));
  const lead = address.startsWith('0x') ? '0x' : '';
  const body = address.slice(lead.length);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Receive to ${wallet.name}`}
        description="The address of this wallet, as a QR code and as text"
        className="h-auto max-w-sm"
      >
        <div className="relative flex min-h-0 flex-col items-center gap-5 overflow-y-auto p-6">
          <DotField pattern="dot-grid" className="inset-0" />
          <div className="relative w-full max-w-64 rounded-card bg-fill-2 p-2.5 inset-ring inset-ring-line">
            <Qr value={address} label={`QR code of the address ${address}`} />
          </div>
          <div className="relative flex w-full flex-col items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              {chains.map((chain) => (
                <Tooltip key={chain.id} content={chain.name}>
                  <span className="flex">
                    <Logo name={chain.name} src={chain.logo} shape="square" size={20} />
                  </span>
                </Tooltip>
              ))}
            </div>
            {/* One piece, so it reads as it is pasted. The first and last four characters, the ones a user checks,
                are white; an `0x` before them is not part of what is checked, so it stays quiet. */}
            <p className="num w-full break-all text-center text-fg-muted text-meta">
              {lead}
              <span className="whitespace-nowrap font-semibold text-white">{body.slice(0, 4)}</span>
              {body.slice(4, -4)}
              <span className="whitespace-nowrap font-semibold text-white">{body.slice(-4)}</span>
            </p>
          </div>
        </div>
        {/* As the footer of the settings: the one action at its own size at the right end, not a bar. */}
        <footer className="flex shrink-0 justify-end border-line border-t p-4">
          <Button size="lg" onClick={() => void copied.run()}>
            {copied.copied ? <Check aria-hidden className="text-pos" /> : <Copy aria-hidden />}
            {copied.copied ? 'Copied' : 'Copy address'}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

function QuickActions({ wallet, wallets }: { wallet: Wallet; wallets: readonly Wallet[] }) {
  const [move, setMove] = useState<Move | null>(null);
  const [receiving, setReceiving] = useState(false);
  const { gasReserve } = usePreferences();
  const money = useMoney();
  // A key that cannot start says why in its tooltip; Receive always can.
  const key = (label: string, Icon: LucideIcon, onPress: () => void, problem: string | null = null) => {
    const face = (
      <button
        key={label}
        type="button"
        disabled={problem !== null}
        onClick={onPress}
        className="group flex min-h-28 w-full cursor-pointer flex-col items-center justify-center gap-2.5 border-line-soft border-r border-b transition-colors duration-200 ease-ui hover:bg-fill-1 disabled:pointer-events-none disabled:opacity-45"
      >
        <span className={ACTION}>
          <Icon aria-hidden className="size-4.5" />
        </span>
        <span className="font-medium text-fg-soft text-meta transition-colors duration-200 ease-ui group-hover:text-white">
          {label}
        </span>
      </button>
    );
    if (problem === null) return face;
    return (
      <Tooltip key={label} content={problem}>
        {/* A disabled button takes no pointer, so the tooltip is on a wrapper that does. */}
        <span className="flex">{face}</span>
      </Tooltip>
    );
  };
  const [send, ...rest] = MOVES;
  return (
    // The six actions as a pad of keys that fills the pane, on the field of dots; the lines of its last row and
    // column lie under its edge.
    <div className="relative min-h-0 flex-1 overflow-hidden border-line-soft border-t">
      <DotField pattern="dot-grid" className="inset-0" />
      <div className="relative -mr-px -mb-px grid h-full grid-cols-3 grid-rows-2">
        {key(send.label, send.icon, () => setMove(send.kind), moveProblem(send.kind, wallet, wallets))}
        {key('Receive', ArrowDownLeft, () => setReceiving(true))}
        {rest.map((item) =>
          key(item.label, item.icon, () => setMove(item.kind), moveProblem(item.kind, wallet, wallets)),
        )}
      </div>
      {move ? (
        <ActionDialog
          spec={moveSpec(move, wallet, wallets, gasReserve, money)}
          open
          onOpenChange={(open) => !open && setMove(null)}
        />
      ) : null}
      <Receive wallet={wallet} open={receiving} onOpenChange={setReceiving} />
    </div>
  );
}

// The parts of a wallet, the largest the strongest, each a step fainter: white, so no part reads as a state and the
// red is kept for actions (owner, 2026-10-15).
const PART = [
  'bg-white',
  'bg-white/70',
  'bg-white/50',
  'bg-white/36',
  'bg-white/26',
  'bg-white/18',
  'bg-white/12',
  'bg-white/8',
];

/** A share as a figure over a short bar, in the colour of its part in the line of the wallet above. */
function Share({ percent, rank }: { percent: string; rank: number }) {
  return (
    <span className="flex flex-col items-end gap-1.5">
      <span className="num font-medium text-fg-strong">{formatApr(percent)}</span>
      <span aria-hidden className="relative block h-0.75 w-16 overflow-hidden rounded-full bg-fill-3">
        <span
          className={cn('grow-w absolute inset-y-0 left-0 rounded-full', PART[Math.min(rank, PART.length - 1)])}
          style={{ '--w': `${Math.max(Number(percent), 2)}%` } as CSSProperties}
        />
      </span>
    </span>
  );
}

/**
 * A balance, and under it what of it cannot be spent now, each only when there is some (owner, 2026-10-15): the part
 * an operation in flight holds, and what a bridge is still bringing, which is not in the balance and is counted
 * nowhere else.
 */
function Amount({ holding }: { holding: Holding }) {
  const { mask } = useHidden();
  const reserved = Number(holding.reserved) > 0;
  const arriving = Number(holding.inTransit) > 0;
  return (
    <span className="flex flex-col items-end gap-0.5">
      <span className="num font-medium text-white">{mask(amountText(holding.amount))}</span>
      {reserved ? <span className="num text-fg-dim text-meta">{mask(amountText(holding.reserved))} held</span> : null}
      {arriving ? (
        <span className="num text-fg-dim text-meta">+{mask(amountText(holding.inTransit))} arriving</span>
      ) : null}
    </span>
  );
}

function Holdings({ wallet, asOf }: { wallet: Wallet; asOf: number }) {
  const columns = useMemo<Column<Holding>[]>(
    () => [
      {
        id: 'asset',
        label: 'Asset',
        cell: (row) => (
          <Subject
            tokens={[row.token]}
            chains={[row.chain]}
            title={row.token.symbol}
            under={
              <>
                {row.token.name}
                {row.token.address === null ? <Tag>Native</Tag> : null}
                {/* A bridged dollar is another token than the one its issuer makes on this chain, and says so. */}
                {row.issuance === 'bridged' ? <Tag>Bridged</Tag> : null}
                {/* A token found in the wallet on chain, not on the token list yet: it has a price and is no honeypot. */}
                {row.listing === 'discovered' ? (
                  <Tooltip content="Not on the token list yet. Shown because it has a price and passed the honeypot check.">
                    <Tag>New</Tag>
                  </Tooltip>
                ) : null}
              </>
            }
          />
        ),
      },
      { id: 'balance', label: 'Balance', cell: (row) => <Amount holding={row} /> },
      { id: 'value', label: 'Value', cell: (row) => <Usd value={row.valueUsd} asOf={asOf} /> },
      {
        id: 'share',
        label: 'Share',
        cell: (row) => <Share percent={row.percent} rank={wallet.holdings.indexOf(row)} />,
      },
    ],
    [asOf, wallet.holdings],
  );
  if (wallet.holdings.length === 0)
    return <p className="py-10 text-center text-fg-soft text-meta">This wallet holds no token</p>;
  return (
    <SimpleTable
      aria-label={`Holdings of ${wallet.name}`}
      columns={columns}
      rows={wallet.holdings}
      rowKey={(row) => `${row.chain}/${row.token.address ?? row.token.symbol}`}
    />
  );
}

/** What a wallet holds as one thin bar in parts, each as long as its share, under the head of its card. */
function Composition({ wallet }: { wallet: Wallet }) {
  // Each part as long as its share, with a hairline between two; each grows in and slides when the shares move.
  return (
    <span aria-hidden className="flex h-1 w-full shrink-0 gap-px overflow-hidden rounded-full bg-fill-2">
      {wallet.holdings.map((holding, rank) => (
        <span
          key={`${holding.chain}/${holding.token.address ?? holding.token.symbol}`}
          className={cn('grow-w h-full shrink-0', PART[Math.min(rank, PART.length - 1)])}
          style={{ '--w': `${Math.max(Number(holding.percent), 0.3)}%` } as CSSProperties}
        />
      ))}
    </span>
  );
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A made-up Solana address of the prototype: 44 characters of base58, different for each wallet added. */
const solanaAddress = (seed: number) =>
  Array.from({ length: 44 }, (_, index) => BASE58[(index * 7 + seed * 13 + 5) % BASE58.length]).join('');

/** A wallet as it is shown: the API's, renamed or added in this session of the prototype. */
type Row = Wallet & { added?: boolean; imported?: boolean };

function Rename({ wallet, onRename }: { wallet: Row; onRename: (name: string) => void }) {
  const [name, setName] = useState(wallet.name);
  const [open, setOpen] = useState(false);
  const valid = /^\S.{0,39}$/.test(name.trim());
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Rename">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={`Rename ${wallet.name}`}>
            <Pencil aria-hidden />
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end">
        <PopoverHeader>Rename wallet</PopoverHeader>
        <form
          className="flex items-center gap-2 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onRename(name.trim());
            setOpen(false);
          }}
        >
          <Input aria-label="Name" maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
          <Button type="submit" size="lg" disabled={!valid}>
            Save
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** The room between two panes, which can be dragged to size them. */

/** Copies a wallet's address; its icon turns into a green check for a moment once it is copied. */
function CopyAddress({ address }: { address: string }) {
  const { copied, run } = useCopied(() => copyText(address));
  return (
    <Tooltip content={copied ? 'Copied' : 'Copy address'}>
      <Button variant="ghost" size="icon" aria-label={copied ? 'Copied' : 'Copy address'} onClick={() => void run()}>
        {copied ? <Check aria-hidden className="text-pos" /> : <Copy aria-hidden />}
      </Button>
    </Tooltip>
  );
}

function Wallets({ data }: { data: WalletList }) {
  const [chosen, setChosen] = useState<string | null>(null);
  // What the user did to the list in this session of the prototype: the mock API is not changed.
  const [names, setNames] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<Row[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [exporting, setExporting] = useState<Row | null>(null);
  const [importing, setImporting] = useState(false);
  const wide = useMediaQuery('(width >= 1024px)');
  const phone = !useMediaQuery('(width >= 700px)');
  const { chain, allowed, setChain } = useWalletChain();
  const family = familyOfChain(chain.caip2);
  // Every wallet of the account, for the rules that count across families (five of each at most).
  const every: Row[] = [...data.wallets, ...added]
    .filter((item) => !removed.includes(item.id))
    .map((item) => ({ ...item, name: names[item.id] ?? item.name }));
  // What is shown (owner, 2026-10-23: one chain at a time): the wallets that can hold tokens on the chain chosen,
  // each with only its holdings there, and their worth counted again from those.
  const wallets = scopedWallets(every, family, { all: false, caips: new Set([chain.caip2]) }, data.asOf);
  const total = worthOf(wallets, data.asOf);
  const wallet = wallets.find((item) => item.id === chosen) ?? wallets[0];

  // Five wallets of each family at most (wallet-rules): Import rests only when both families are full.
  const full = { evm: addProblem(every, 'evm'), solana: addProblem(every, 'solana') };
  const room = full.evm === null || full.solana === null;

  /**
   * A wallet added in the prototype, made here or imported: empty, with an address made up from how many there
   * are. An imported one's address is made up too: nothing is worked out from its key.
   */
  const add = (family: 'evm' | 'solana', name: string, imported: boolean) => {
    // Checked again here, so no path into the list can pass the limit.
    if (!canAddWallet(every, family)) return;
    const id = `added-${added.length + 1}`;
    const filler = (wallets.length + 11).toString(16).padStart(2, '0');
    // A wallet of the other family is shown at once: the view moves to the first chain of its family.
    if (familyOfChain(chain.caip2) !== family) {
      const next = allowed.find((item) => familyOfChain(item.caip2) === family);
      if (next) setChain(next.id);
    }
    setAdded((before) => [
      ...before,
      {
        id,
        name,
        kind: 'embedded',
        family,
        address: family === 'evm' ? `0x${filler.repeat(20)}` : solanaAddress(wallets.length),
        valueUsd: { status: 'ok', value: '0.00', observedAt: data.asOf },
        percent: '0.00',
        holdings: [],
        added: true,
        imported,
      },
    ]);
    setChosen(id);
    notices.actionConfirmed(imported ? `${name} imported` : `${name} created`);
  };
  const create = (family: 'evm' | 'solana') =>
    add(family, `${family === 'solana' ? 'Solana' : 'Wallet'} ${wallets.length + 1}`, false);

  const spec: ActionSpec | null = exporting
    ? {
        title: `Export ${exporting.name}`,
        fields: () => [],
        rows: () => [
          { label: 'Wallet', value: shortAddress(exporting.address) },
          { label: 'Shown by', value: 'Your wallet provider' },
          { label: 'Seen by Invictus', value: 'Never' },
        ],
        commit: () => 'Export key',
        progress: () => `Exporting the key of ${exporting.name}`,
        done: () => 'Key shown by your wallet provider',
        operation: () => ({ kind: 'export-key', subjects: [exporting.id], chain: null }),
      }
    : null;

  if (!wallet)
    return (
      <p className="py-16 text-center text-fg-soft">
        {every.length === 0
          ? 'No wallet is left. Create one.'
          : `No wallet on ${chain.name} yet. Create one, or switch the chain above.`}
      </p>
    );
  const list = (
    <>
      <CardHead title="Wallets" count={wallets.length}>
        <div className="flex items-center gap-3">
          <Usd value={total} asOf={data.asOf} />
          {/* An account holds five wallets at most, made or imported; at five both buttons say why they rest. */}
          <Tooltip
            content={room ? 'Import a wallet from its private key' : `Up to ${MOST_WALLETS} wallets of each family`}
          >
            <span className="flex">
              {/* On a phone the two buttons are their icons, so the name of the card keeps its room. */}
              <Button
                variant="chip"
                size={phone ? 'icon' : 'lg'}
                aria-label="Import"
                disabled={!room}
                onClick={() => setImporting(true)}
              >
                <KeyRound aria-hidden />
                {phone ? null : 'Import'}
              </Button>
            </span>
          </Tooltip>
          <WalletNew full={full} compact={phone} onCreate={create} />
        </div>
      </CardHead>
      <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {wallets.map((item) => {
          const active = item.id === wallet.id;
          return (
            <li
              key={item.id}
              className={cn(
                'relative flex h-18 shrink-0 items-center gap-1 border-line-soft border-t pr-3 transition-colors duration-200 ease-ui hover:bg-fill-1',
                // The chosen wallet as the user's own row of Rewards: a faint tint and the red line at its left edge.
                active && 'bg-accent/6',
              )}
            >
              {active ? <span aria-hidden className="absolute inset-y-0 left-0 w-0.5 bg-accent" /> : null}
              <button
                type="button"
                aria-pressed={active}
                onClick={() => setChosen(item.id)}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 pl-5 text-left"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-semibold text-white">{item.name}</span>
                    {item.kind === 'linked' ? <Tag>Linked</Tag> : null}
                    {item.imported ? <Tag>Imported</Tag> : null}
                  </span>
                  <span className="num text-fg-dim text-meta">{shortAddress(item.address)}</span>
                </span>
                {/* The value alone, with no share under it (owner, 2026-10-15). */}
                <Pill tone={active ? 'accent' : 'neutral'}>
                  <Usd value={item.valueUsd} asOf={data.asOf} />
                </Pill>
              </button>
              <CopyAddress address={item.address} />
              <Rename wallet={item} onRename={(name) => setNames((before) => ({ ...before, [item.id]: name }))} />
              {item.kind === 'embedded' ? (
                <Tooltip content="Export key">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Export the key of ${item.name}`}
                    onClick={() => setExporting(item)}
                  >
                    <KeyRound aria-hidden />
                  </Button>
                </Tooltip>
              ) : (
                // Only a wallet that was linked can be taken off: one the provider made stays with the account.
                <Tooltip content="Unlink">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Unlink ${item.name}`}
                    onClick={() => {
                      setRemoved((before) => [...before, item.id]);
                      notices.actionConfirmed(`${item.name} unlinked`);
                    }}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </Tooltip>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
  const actions = (
    <>
      <CardHead title="Quick actions">
        <span className="truncate text-fg-muted text-meta">
          {wallet.name} · {chain.name}
        </span>
      </CardHead>
      <QuickActions wallet={wallet} wallets={wallets} />
    </>
  );
  const holdings = (
    <>
      <CardHead title="Holdings" count={wallet.holdings.length}>
        <Usd value={wallet.valueUsd} asOf={data.asOf} />
      </CardHead>
      <div className="shrink-0 px-5 pb-3">
        <Composition wallet={wallet} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Holdings wallet={wallet} asOf={data.asOf} />
      </div>
    </>
  );
  const overlay = (
    <>
      {spec ? <ActionDialog spec={spec} open onOpenChange={(open) => !open && setExporting(null)} /> : null}
      <WalletImport
        full={full}
        open={importing}
        onOpenChange={setImporting}
        onImport={({ family, name }) => add(family, name ?? `Imported ${wallets.length + 1}`, true)}
      />
    </>
  );
  // Panes side by side need room: below 1024px the three parts stand one under the other and the page scrolls.
  if (!wide)
    return (
      <div className="flex flex-col gap-4">
        <section className={cn('flex flex-col overflow-hidden', PANEL)}>{list}</section>
        <section className={cn('flex min-h-72 flex-col overflow-hidden', PANEL)}>{actions}</section>
        <section className={cn('flex flex-col overflow-hidden', PANEL)}>{holdings}</section>
        {overlay}
      </div>
    );
  return (
    <div className="flex min-h-150 flex-1 flex-col">
      <Group orientation="vertical">
        <ResizablePanel defaultSize="44" minSize="28">
          <Group orientation="horizontal">
            <ResizablePanel defaultSize="62" minSize="40" className="flex min-w-0 flex-col">
              <section className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', PANEL)}>{list}</section>
            </ResizablePanel>
            <ResizeHandle />
            <ResizablePanel minSize="26" className="flex min-w-0 flex-col">
              <section className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', PANEL)}>{actions}</section>
            </ResizablePanel>
          </Group>
        </ResizablePanel>
        <ResizeHandle across />
        <ResizablePanel minSize="24" className="flex min-h-0 flex-col">
          <section className={cn('flex min-h-0 flex-1 flex-col overflow-hidden', PANEL)}>{holdings}</section>
        </ResizablePanel>
      </Group>
      {overlay}
    </div>
  );
}

/**
 * Wallets, after the portfolio of the earlier terminal: the wallets and the quick actions side by side, and under
 * them the holdings of the chosen wallet, in panes whose sizes can be dragged. One request for all wallets of the
 * account.
 */
export function WalletsTab() {
  const query = useWallets();
  return (
    <ViewState
      fill
      query={query}
      name="The wallets"
      isEmpty={(data) => data.wallets.length === 0}
      empty="No wallet yet. Sign in to get one, or link your own."
    >
      {(data) => <Wallets data={data} />}
    </ViewState>
  );
}
