'use client';

import type { OperationRequest, WalletList } from '@invictus/contracts';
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
import { ActionDialog, type ActionSpec } from '@/features/actions/components/action-dialog';
import { stepUp } from '@/features/actions/model/step-up';
import { useCopied, useMediaQuery, useMoney } from '@/hooks';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy';
import { formatApr, formatUsd, shortAddress } from '@/lib/format';
import type { Money } from '@/lib/fx';
import { logoSrc } from '@/lib/logos';
import { hasValue, shownNumber } from '@/lib/measured';
import { typedUnits } from '@/lib/units';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { useWallets } from '../hooks/use-portfolio';
import { useWalletChain } from '../hooks/use-wallet-chain';
import { useWalletEdits } from '../hooks/use-wallet-edits';
import {
  addProblem,
  bridgeReceivers,
  bridgeTargets,
  canAddWallet,
  familyOfChain,
  holdingText,
  holdsAny,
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
import { ApprovalsButton } from './approvals';
import { CardHead, Subject } from './card';
import { Qr } from './qr';
import { type Column, SimpleTable } from './simple-table';
import { Usd, useHidden } from './values';
import { ViewState } from './view-state';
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

// A key of the pad: a round face of the base with its icon in white, and no red; pointed at, it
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
 * What a move costs on the network, and when a bridge arrives, are the API's to say: the cost in the review the next
 * press shows, the arrival once a bridge quote exists. Never a guessed figure.
 */
const IN_REVIEW = 'In the review';
const NOT_QUOTED = 'Unavailable until quoted';
const FAMILY = { evm: 'EVM', solana: 'Solana' } as const;
const chainName = (chain: string) => chainOf(chain)?.name ?? 'an unknown chain';

/**
 * One of the five actions that move funds, for a wallet: what it asks and what it will do, held to the rules of
 * `wallet-rules`. Funds move only to and from wallets of the same family, an address is checked
 * by the rules of the token's chain, and an amount is never more than can be spent. Each rule is applied twice:
 * by what a field offers, and again by `blocked`, so a value that got past a field still cannot be sent.
 */
export const moveSpec = (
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
  // A menu of the wallet's tokens, each with its logo, chain, what can be spent and its worth.
  const asset = {
    id: 'asset',
    kind: 'token' as const,
    label: 'Token',
    options: wallet.holdings.map((item, index) => ({
      value: String(index),
      symbol: item.token.symbol,
      logo: logoSrc(item.token.logo),
      chain: item.token.chain,
      amount: amountText(holdingText(item, 'available')),
      usd: hasValue(item.valueUsd) ? formatUsd(item.valueUsd.value, money) : null,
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
      priceUsd: shownNumber(chosen?.priceUsd),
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
    value: chainName(holding(values)?.token.chain ?? ''),
  });
  const cost = { label: 'Network cost', value: IN_REVIEW };
  /**
   * The token and amount a move sends, as the contract takes them: the token by its address (`native` for the chain's
   * coin) on its chain, and the amount typed in its base units; null until both are chosen.
   */
  const moved = (values: Record<string, string>) => {
    const chosen = holding(values);
    const units = chosen ? typedUnits(values.amount ?? '', chosen.token.decimals) : null;
    return chosen && units !== null && units !== '0'
      ? { chain: chosen.token.chain, token: chosen.token.address ?? 'native', amount: units }
      : null;
  };
  /** A move sent with what it moves, or nothing while the token or the amount is not chosen. */
  const moveOf = (
    values: Record<string, string>,
    build: (what: NonNullable<ReturnType<typeof moved>>) => OperationRequest,
  ) => {
    const what = moved(values);
    return what ? build(what) : [];
  };
  /** The checks every move shares: a token of this wallet is chosen. */
  const held = (values: Record<string, string>) => {
    const chosen = holding(values);
    if (!chosen) return 'Choose a token this wallet holds';
    if ((values.amount?.trim().split('.')[1]?.length ?? 0) > chosen.token.decimals)
      return `${chosen.token.symbol} supports at most ${chosen.token.decimals} decimal places`;
    if (!moved(values)) return 'Enter an amount greater than zero';
    return null;
  };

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
          placeholder:
            familyOfChain(holding(values)?.token.chain ?? '') === 'solana' ? 'Solana address' : 'EVM address, 0x…',
          check: (value) => recipientProblem(value, familyOfChain(holding(values)?.token.chain ?? ''), wallet.address),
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
        held(values) ??
        recipientProblem(values.to ?? '', familyOfChain(holding(values)?.token.chain ?? ''), wallet.address),
      commit: () => 'Send',
      progress: (values) => `Sending ${sum(values)}`,
      done: (values) => `Sent ${sum(values)}`,
      operation: (values) =>
        moveOf(values, (what) => ({ kind: 'send', wallet: wallet.id, to: (values.to ?? '').trim(), ...what })),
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
      operation: (values) =>
        moveOf(values, (what) => ({ kind: 'transfer', fromWallet: wallet.id, toWallet: values.to ?? '', ...what })),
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
      // `amount` is what each wallet receives (contracts #62 says so).
      operation: (values) =>
        moveOf(values, (what) => ({
          kind: 'distribute',
          fromWallet: wallet.id,
          toWallets: peers.map((item) => item.id),
          ...what,
        })),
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
              value: chain.id,
              label: chain.name,
              aside: familyOfChain(chain.id) === wallet.family ? 'This wallet' : 'Another wallet',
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
        { label: 'From', value: chainName(holding(values)?.token.chain ?? '') },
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
        const problem = held(values);
        if (problem || !chosen) return problem;
        if (!bridgeTargets(chosen, CHAINS, wallets).some((chain) => chain.id === values.to))
          return 'Choose a chain a wallet of yours can receive on';
        // The receiving wallet must be of the destination chain's family.
        const to = receiver(values);
        return to && to.family === familyOfChain(values.to ?? '') ? null : 'Choose a wallet that can receive there';
      },
      commit: () => 'Bridge',
      progress: (values) => `Bridging ${sum(values)} to ${chainName(values.to ?? '')}`,
      done: (values) => `Bridged ${sum(values)} to ${chainName(values.to ?? '')}`,
      operation: (values) =>
        moveOf(values, ({ chain, ...what }) => ({
          kind: 'bridge',
          fromChain: chain,
          toChain: chainOf(values.to ?? '')?.id ?? chain,
          wallet: wallet.id,
          toWallet: receiver(values)?.id ?? '',
          ...what,
        })),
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
    // Nothing is sent: this moves every token of the other wallet, while the contract's consolidate swaps a wallet's
    // tokens on one chain into its native or stable coin. It stays "Coming soon" until the two agree.
    operation: () => [],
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
// red is kept for actions.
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
/** A holding's part of its wallet; a dash and no bar while the wallet's value is not known. */
function Share({ percent, rank }: { percent: string | null; rank: number }) {
  if (percent === null) return <span className="num text-fg-dim">—</span>;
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
 * A balance, and under it what of it cannot be spent now, each only when there is some: the part
 * an operation in flight holds, and what a bridge is still bringing, which is not in the balance and is counted
 * nowhere else.
 */
function Amount({ holding }: { holding: Holding }) {
  const { mask } = useHidden();
  const reserved = holdsAny(holding, 'reserved');
  const arriving = holdsAny(holding, 'inTransit');
  return (
    <span className="flex flex-col items-end gap-0.5">
      <span className="num font-medium text-white">{mask(amountText(holdingText(holding, 'amount')))}</span>
      {reserved ? (
        <span className="num text-fg-dim text-meta">{mask(amountText(holdingText(holding, 'reserved')))} held</span>
      ) : null}
      {arriving ? (
        <span className="num text-fg-dim text-meta">
          +{mask(amountText(holdingText(holding, 'inTransit')))} arriving
        </span>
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
            chains={[row.token.chain]}
            title={row.token.symbol}
            under={
              <>
                {row.token.name}
                {row.token.address === null ? <Tag>Native</Tag> : null}
                {/* A bridged dollar is another token than the one its issuer makes on this chain, and says so. */}
                {row.issuance === 'bridged' ? <Tag>Bridged</Tag> : null}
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
      rowKey={(row) => `${row.token.chain}/${row.token.address ?? row.token.symbol}`}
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
          key={`${holding.token.chain}/${holding.token.address ?? holding.token.symbol}`}
          className={cn('grow-w h-full shrink-0', PART[Math.min(rank, PART.length - 1)])}
          style={
            { '--w': `${holding.percent === null ? 0 : Math.max(Number(holding.percent), 0.3)}%` } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

/** A wallet as it is shown: the API's. */
type Row = Wallet;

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
  const edits = useWalletEdits();
  const wide = useMediaQuery('(width >= 1024px)');
  const phone = !useMediaQuery('(width >= 700px)');
  const { chain, allowed, setChain } = useWalletChain();
  const family = familyOfChain(chain.id);
  // Every wallet of the account, for the rules that count across families (five of each at most).
  const every: Row[] = data.wallets;
  // What is shown (one chain at a time): the wallets that can hold tokens on the chain chosen,
  // each with only its holdings there, and their worth counted again from those.
  const wallets = scopedWallets(every, family, { all: false, slugs: new Set([chain.id]) }, data.asOf);
  const total = worthOf(wallets, data.asOf);
  const wallet = wallets.find((item) => item.id === chosen) ?? wallets[0];

  // Five wallets of each family at most (wallet-rules): Import rests only when both families are full.
  const full = { evm: addProblem(every, 'evm'), solana: addProblem(every, 'solana') };
  const room = full.evm === null || full.solana === null;

  /** Makes a wallet with the wallet provider and registers it; the list is read again from the API. */
  const create = async (family: 'evm' | 'solana') => {
    // Checked again here, so no path into the list can pass the limit; the API refuses it as well.
    if (!canAddWallet(every, family)) return;
    const id = await edits.create(family, `${family === 'solana' ? 'Solana' : 'Wallet'} ${every.length + 1}`);
    if (id === null) return;
    // A wallet of the other family is shown at once: the view moves to the first chain of its family.
    if (familyOfChain(chain.id) !== family) {
      const next = allowed.find((item) => familyOfChain(item.id) === family);
      if (next) setChain(next.id);
    }
    setChosen(id);
  };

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
          {/* Import rests until it goes through the wallet provider's own import with a step-up: a key is never typed
              into the terminal itself. */}
          <Tooltip
            content={room ? 'Import comes with a verified step-up' : `Up to ${MOST_WALLETS} wallets of each family`}
          >
            <span className="flex">
              {/* On a phone the two buttons are their icons, so the name of the card keeps its room. */}
              <Button variant="chip" size={phone ? 'icon' : 'lg'} aria-label="Import" disabled>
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
                  </span>
                  <span className="num text-fg-dim text-meta">{shortAddress(item.address)}</span>
                </span>
                {/* The value alone, with no share under it. */}
                <Pill tone={active ? 'accent' : 'neutral'}>
                  <Usd value={item.valueUsd} asOf={data.asOf} />
                </Pill>
              </button>
              <CopyAddress address={item.address} />
              <Rename wallet={item} onRename={(name) => void edits.rename(item.id, name)} />
              {item.kind === 'embedded' ? (
                <ExportKey address={item.address} family={item.family} name={item.name} />
              ) : (
                // Only a wallet that was linked can be taken off: one the provider made stays with the account.
                <Tooltip content="Unlink">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Unlink ${item.name}`}
                    onClick={() => void edits.unlink(item.id, item.name)}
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
        <span className="flex items-center gap-3">
          <ApprovalsButton walletId={wallet.id} name={wallet.name} />
          <Usd value={wallet.valueUsd} asOf={data.asOf} />
        </span>
      </CardHead>
      <div className="shrink-0 px-5 pb-3">
        <Composition wallet={wallet} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Holdings wallet={wallet} asOf={data.asOf} />
      </div>
    </>
  );
  // Panes side by side need room: below 1024px the three parts stand one under the other and the page scrolls.
  if (!wide)
    return (
      <div className="flex flex-col gap-4">
        <section className={cn('flex flex-col overflow-hidden', PANEL)}>{list}</section>
        <section className={cn('flex min-h-72 flex-col overflow-hidden', PANEL)}>{actions}</section>
        <section className={cn('flex flex-col overflow-hidden', PANEL)}>{holdings}</section>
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

/**
 * The export of an embedded wallet's key: a step-up signed with that wallet (`/v1/me/step-up`, action `export-key`),
 * then the wallet vendor's own export, whose frame on the vendor's domain shows the key. The terminal never reads it
 *. Any failure stops before the key is shown, and says why.
 */
function ExportKey({ address, family, name }: { address: string; family: 'evm' | 'solana'; name: string }) {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  if (auth.status !== 'signed-in') return null;
  const run = async () => {
    setBusy(true);
    try {
      await stepUp({ action: 'export-key' }, address, auth.signChallenge);
      await auth.exportKey(address, family);
    } catch (cause) {
      notices.actionFailed(
        `The key of ${name} was not shown`,
        cause instanceof Error ? cause.message : 'The step-up did not finish',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Tooltip content="Export the key, after you sign a step-up">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Export the key of ${name}`}
        disabled={busy || auth.demo}
        aria-busy={busy}
        onClick={() => void run()}
      >
        <KeyRound aria-hidden />
      </Button>
    </Tooltip>
  );
}
