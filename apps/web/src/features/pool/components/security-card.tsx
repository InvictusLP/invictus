'use client';

import type { Measured, SecurityCheck, TokenSecurity } from '@invictus/contracts';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { MeasuredValue } from '@/components/states/measured-value';
import { Tooltip } from '@/components/ui/tooltip';
import { hasValue } from '@/lib/measured';

/**
 * Each check as the grid names it, and what it means. A check named by a risk (a honeypot, an
 * authority still held) is safe when the answer is No, so No is the green answer there and Yes the red; only a check
 * named by a good thing (open source) is green on Yes. `inverse` marks the risks.
 */
const CHECK: Record<SecurityCheck, { label: string; hint: string; inverse?: true }> = {
  honeypot: { label: 'Honeypot', hint: 'Whether the token can be bought but not sold', inverse: true },
  'open-source': { label: 'Open source', hint: 'Whether the contract code is published and verified' },
  proxy: { label: 'Proxy', hint: 'Whether its owner can swap the code behind the token', inverse: true },
  mintable: { label: 'Mint auth', hint: 'Whether someone can still make more of the token', inverse: true },
  'owner-can-change-balance': {
    label: 'Balance auth',
    hint: 'Whether someone can change what an address holds',
    inverse: true,
  },
  'hidden-owner': {
    label: 'Hidden owner',
    hint: 'An owner that keeps control after ownership looks given up',
    inverse: true,
  },
  blacklist: { label: 'Blacklist', hint: 'Whether the owner can stop an address from trading', inverse: true },
  'transfer-pausable': { label: 'Pause auth', hint: 'Whether the owner can stop every transfer', inverse: true },
  freezable: { label: 'Freeze auth', hint: "Whether someone can still freeze a holder's tokens", inverse: true },
  'metadata-mutable': {
    label: 'Metadata auth',
    hint: "Whether the token's name and image can be changed",
    inverse: true,
  },
  'transfer-fee': { label: 'Transfer fee', hint: 'Whether the token takes a fee on every transfer', inverse: true },
  'transfer-hook': {
    label: 'Transfer hook',
    hint: 'Whether a program runs on every transfer and may stop it',
    inverse: true,
  },
};

const percent = (value: string | null) => (value === null ? '—' : `${value}%`);

/** One cell of the grid: a name over its answer. */
function Cell({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col justify-between gap-0.5 py-2.5 pr-2 pl-4">
      <Tooltip content={hint}>
        <span className="cursor-help text-fg-dim text-meta leading-tight">{label}</span>
      </Tooltip>
      <span className="num truncate font-medium">{children}</span>
    </div>
  );
}

/** A check's answer: its word, green when it is safe and red when it is not. */
function Answer({ check, safe }: { check: SecurityCheck; safe: boolean }) {
  const yes = CHECK[check].inverse ? !safe : safe;
  return <span className={safe ? 'text-pos' : 'text-neg'}>{yes ? 'Yes' : 'No'}</span>;
}

/**
 * A tax of the token: left out where the chain has none (`not-applicable`), written as not read where it was not
 * measured, never as nothing.
 */
function Tax({
  label,
  hint,
  tax,
  asOf,
}: {
  label: string;
  hint: string;
  tax: TokenSecurity['buyTaxPercent'];
  asOf: number;
}) {
  if (tax.value.status === 'unavailable' && tax.value.reason === 'not-applicable') return null;
  return (
    <Cell label={label} hint={hint}>
      <span className="text-white">
        <MeasuredValue value={tax.value} format={percent} asOf={asOf} />
      </span>
    </Cell>
  );
}

/** Whether GoPlus answered any check of the security data: its attribution is shown only then. */
const fromGoPlus = (security: Measured<TokenSecurity>) =>
  hasValue(security) && security.value.checks.some((item) => item.source === 'goplus');

/** The checks and the figures of the feed, three to a row. */
function Grid({ security, asOf }: { security: TokenSecurity; asOf: number }) {
  return (
    <div className="grid grid-cols-3 border-line-soft border-t">
      {security.checks.map((item) => (
        <Cell key={item.check} label={CHECK[item.check].label} hint={CHECK[item.check].hint}>
          <Answer check={item.check} safe={item.risk === 'none'} />
        </Cell>
      ))}
      <Tax label="Buy tax" hint="What the token itself takes on a buy" tax={security.buyTaxPercent} asOf={asOf} />
      <Tax label="Sell tax" hint="What the token itself takes on a sell" tax={security.sellTaxPercent} asOf={asOf} />
    </div>
  );
}

/**
 * The security card of the Token tab (DI-006): what GoPlus says of the base token, each check a
 * Yes or a No in a grid of three, then its taxes and how its supply and liquidity are held. A check GoPlus did not
 * answer is left out, never shown as Yes, and no answer at all says so: the simulation, not this card, decides a
 * trade.
 */
export function SecurityCard({ security }: { security: Measured<TokenSecurity> }) {
  const answered = hasValue(security) && security.status !== 'provisional';
  return (
    <section aria-label="Security" className="flex flex-col">
      <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
        <h3 className="font-medium text-fg-dim text-meta">Security</h3>
        {fromGoPlus(security) ? (
          <Image src="/images/providers/goplus.webp" alt="GoPlus" width={60} height={12} className="h-3 w-auto" />
        ) : null}
      </div>
      {answered ? (
        <Grid security={security.value} asOf={security.observedAt} />
      ) : security.status === 'provisional' ? (
        <p className="px-4 pb-3 text-fg-soft text-meta">
          Security data is provisional ({security.source}). A trade is still simulated first.
        </p>
      ) : (
        <p className="px-4 pb-3 text-fg-soft text-meta">
          {security.status === 'unavailable' ? security.reason : 'GoPlus did not answer.'} A trade is still simulated
          first.
        </p>
      )}
    </section>
  );
}
