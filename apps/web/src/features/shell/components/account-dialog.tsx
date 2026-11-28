'use client';

import { Check, Copy, Plus, ShieldCheck, Wallet } from 'lucide-react';
import Image from 'next/image';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { notices } from '@/components/ui/toast';
import { HandleStatus } from '@/features/handles/components/handle-status';
import {
  claimProblem,
  cooldownText,
  useClaimHandle,
  useHandleCheck,
  useProfile,
} from '@/features/handles/hooks/use-handles';
import { useCopied } from '@/hooks/use-copied';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/copy';
import { telegramBot } from '@/lib/env';
import { LINKABLE, type Linkable, type SignInMethod, useAuth } from '@/providers/auth';
import { AccountAvatar } from './account-avatar';
import { SessionList } from './session-list';
import { TelegramLink } from './telegram-link';

export type AccountView = 'profile' | 'security';

/** The two ways to sign in (Google or Telegram only), each with its own mark. */
const PROVIDER: Record<Linkable, { label: string; logo: string; about: string }> = {
  google: { label: 'Google', logo: '/images/auth/google.svg', about: 'Your Google account' },
  telegram: { label: 'Telegram', logo: '/images/auth/telegram.svg', about: 'Your Telegram account' },
};
/** The provider a linked method belongs to, from the start of its key; a wallet or another kind has none. */
const providerOf = (method: Pick<SignInMethod, 'key'>) =>
  LINKABLE.find((kind) => method.key.startsWith(`${kind}:`)) ?? null;
/** The mark of the way the user signed in, by its name in words ("Google"). */
const providerNamed = (name: string) => LINKABLE.find((kind) => PROVIDER[kind].label === name) ?? null;

/** The mark of a way to sign in, on a light tile so every logo reads on any theme. */
function ProviderMark({ kind, size = 'md' }: { kind: Linkable | null; size?: 'sm' | 'md' | 'lg' }) {
  const box =
    size === 'sm'
      ? 'size-5 rounded-tag p-0.5'
      : size === 'md'
        ? 'size-9 rounded-control p-1.5'
        : 'size-11 rounded-control p-2';
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center bg-light', box, !kind && 'bg-fill-4')}>
      {kind ? (
        <Image src={PROVIDER[kind].logo} alt="" width={48} height={48} unoptimized className="size-full" />
      ) : (
        <Wallet className="size-full text-fg-soft" />
      )}
    </span>
  );
}

/** A figure of the profile that can be copied: its name, the figure, and a button that copies it in full. */
function CopyField({ label, value }: { label: string; value: string }) {
  const { copied, run } = useCopied(() => copyText(value, 'Address'));
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 rounded-control bg-surface px-4 py-3 inset-ring inset-ring-line">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-fg-dim text-meta">{label}</span>
        <span className="num truncate text-white">{value}</span>
      </span>
      <Button
        variant="icon"
        size="icon"
        aria-label={copied ? 'Copied' : `Copy ${label.toLowerCase()}`}
        onClick={() => void run()}
      >
        {copied ? <Check aria-hidden className="text-pos" /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}

/** A heading of the account views: a name and a line on what it holds. */
function Heading({ title, about }: { title: string; about: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="font-semibold text-white">{title}</h3>
      <p className="text-fg-soft text-meta">{about}</p>
    </div>
  );
}

/**
 * The username, the user's name across Invictus, changed from the profile and not from Settings:
 * unique whatever the case and first come, first served (`packages/schemas/src/private/handles.ts`). The box says
 * while typing whether the name is free; the claim's own answer is what counts, so a name taken in the meantime is
 * refused there and said so under the box. A username can be changed again 30 days after it was last set.
 */
function UsernameField() {
  const id = useId();
  const profile = useProfile();
  const current = profile.data?.username ?? '';
  // What the user typed, or null while the box shows the username as it is. A username is lowercase: the name is
  // lowered as it is read, and the box itself only when it is left, so the caret never jumps while typing.
  const [typed, setTyped] = useState<string | null>(null);
  const value = (typed ?? current).trim().toLowerCase();
  const state = useHandleCheck('username', value);
  const claim = useClaimHandle('username');
  const until = profile.data?.usernameChangeableAt ?? null;
  const ready = until === null && value !== current && state === 'available' && !claim.isPending;
  return (
    <section aria-label="Username" className="flex flex-col gap-3">
      <label htmlFor={id}>
        <Heading title="Username" about="Your name across Invictus. One to each person, first come, first served." />
      </label>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          claim.mutate(value, {
            onSuccess: () => {
              setTyped(null);
              notices.accountUpdated('Username saved');
            },
          });
        }}
      >
        <Input
          id={id}
          autoComplete="off"
          spellCheck={false}
          maxLength={20}
          placeholder="Choose a username"
          aria-invalid={state === 'invalid' || state === 'taken' || state === 'reserved' ? true : undefined}
          disabled={until !== null || profile.isPending}
          value={typed ?? current}
          onChange={(event) => {
            setTyped(event.target.value);
            claim.reset();
          }}
          onBlur={() => typed !== null && setTyped(value)}
        />
        <Button type="submit" size="md" disabled={!ready}>
          {claim.isPending ? 'Saving…' : 'Save'}
        </Button>
      </form>
      {until !== null ? (
        <p className="text-fg-soft text-meta">{cooldownText(until)}</p>
      ) : (
        <HandleStatus
          kind="username"
          value={value}
          state={value === current ? null : state}
          refused={claim.isError ? claimProblem(claim.error) : null}
          hint={current ? `You are @${current}` : 'You have no username yet'}
        />
      )}
    </section>
  );
}

/**
 * The account of the signed-in user, in the look of the settings: Profile, who they are and the
 * ways they sign in; Security, those ways with one to remove or add. At least one way always stays, so the account can
 * be reached. Sessions are listed and ended there too; the signer permission comes with the signer, under a safety review.
 */
export function AccountDialog({
  view,
  onViewChange,
}: {
  view: AccountView | null;
  onViewChange: (view: AccountView | null) => void;
}) {
  const auth = useAuth();
  if (auth.status !== 'signed-in') return null;
  return (
    <Dialog open={view !== null} onOpenChange={(open) => !open && onViewChange(null)}>
      <DialogContent
        title="Account"
        description="Your profile and the ways you sign in"
        className="h-auto max-w-lg"
        footer={
          <>
            <Button variant="chip" size="lg" onClick={() => void auth.signOut()}>
              Sign out
            </Button>
            <DialogClose asChild>
              <Button size="lg" className="ml-auto">
                Done
              </Button>
            </DialogClose>
          </>
        }
      >
        <AccountContent view={view ?? 'profile'} onViewChange={onViewChange} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Shared account body: desktop dialog or a view inside the mobile navigation drawer (fresher).
 * Profile is who the user is: a card with the picture ringed in the accent, the name, and the way they signed in with
 * its mark; then the username, which is changed here; then the figures to copy; then their ways to sign in as marks. Security lists those ways as cards with one
 * to remove, then offers Google and Telegram as two tiles to add, then what comes with the session service.
 */
export function AccountContent({
  view,
  onViewChange,
  onLink,
}: {
  view: AccountView;
  onViewChange: (view: AccountView) => void;
  onLink?: (action: () => void) => void;
}) {
  const auth = useAuth();
  const [removing, setRemoving] = useState<string | null>(null);
  if (auth.status !== 'signed-in') return null;
  const { account, methods } = auth;
  const lastOne = methods.length <= 1;
  const signedWith = providerNamed(account.method);
  const open = LINKABLE.filter((kind) => !methods.some((method) => providerOf(method) === kind));

  const remove = async (method: SignInMethod) => {
    if (!method.unlink || lastOne) return;
    setRemoving(method.key);
    try {
      await method.unlink();
      notices.accountUpdated(`${method.label} removed`);
    } catch {
      notices.accountFailed(`${method.label} could not be removed`);
    } finally {
      setRemoving(null);
    }
  };
  const link = (kind: Linkable) => (onLink ? onLink(() => auth.link(kind)) : auth.link(kind));

  return (
    <Tabs value={view} onValueChange={(next) => onViewChange(next as AccountView)}>
      <div className="h-12 border-line border-b px-5">
        <TabsList aria-label="Account">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="profile">
        <div className="flex flex-col gap-5 p-5">
          <section
            aria-label="You"
            className="relative isolate flex items-center gap-4 overflow-hidden rounded-panel bg-surface p-5 inset-ring inset-ring-line"
          >
            {/* A soft light of the accent from the corner, the one touch of colour on the card. */}
            <span aria-hidden className="accent-corner absolute inset-0 -z-10" />
            <span className="rounded-full p-0.5 ring-2 ring-accent/70">
              <AccountAvatar account={account} size="lg" />
            </span>
            <span className="flex min-w-0 flex-col gap-1.5">
              <span className="truncate font-semibold text-pair text-white">{account.name}</span>
              {account.handle ? <span className="truncate text-fg-soft">{account.handle}</span> : null}
              <span className="inline-flex w-fit items-center gap-1.5 rounded-pill bg-fill-3 py-1 pr-2.5 pl-1 text-fg text-meta">
                <ProviderMark kind={signedWith} size="sm" />
                Signed in with {account.method}
              </span>
            </span>
          </section>

          <UsernameField />

          <section aria-label="Details" className="flex flex-col gap-2">
            <CopyField label="Account ID" value={account.id} />
            {/* A wallet is shown only when one is linked to the account, at sign-up or added later. */}
            {account.address ? <CopyField label="Wallet" value={account.address} /> : null}
          </section>

          <section
            aria-label="Ways to sign in"
            className="flex items-center justify-between gap-4 rounded-control bg-surface px-4 py-3 inset-ring inset-ring-line"
          >
            <span className="flex items-center gap-3">
              <span className="flex -space-x-1.5">
                {methods.map((method) => (
                  <ProviderMark key={method.key} kind={providerOf(method)} size="sm" />
                ))}
              </span>
              <span className="text-fg">
                {methods.length} {methods.length === 1 ? 'way' : 'ways'} to sign in
              </span>
            </span>
            <Button variant="chip" size="sm" onClick={() => onViewChange('security')}>
              Manage
            </Button>
          </section>
        </div>
      </TabsContent>

      <TabsContent value="security">
        <div className="flex flex-col gap-6 p-5">
          <section aria-label="Your ways to sign in" className="flex flex-col gap-3">
            <Heading title="Your ways to sign in" about="Any of these opens your account. One always stays." />
            <ul className="flex flex-col gap-2">
              {methods.map((method) => (
                <li
                  key={method.key}
                  className="flex items-center gap-3 rounded-control bg-surface px-3 py-2.5 inset-ring inset-ring-line"
                >
                  <ProviderMark kind={providerOf(method)} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-2 font-medium text-white">
                      {method.label}
                      <span className="inline-flex items-center gap-1 rounded-pill bg-pos/12 px-1.5 py-0.5 font-medium text-caps text-pos">
                        <Check aria-hidden className="size-3" />
                        Linked
                      </span>
                    </span>
                    <span className="num truncate text-fg-soft text-meta">{method.detail}</span>
                  </span>
                  {method.unlink ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={lastOne || removing !== null}
                      aria-busy={removing === method.key}
                      title={lastOne ? 'The last way to sign in cannot be removed' : undefined}
                      onClick={() => void remove(method)}
                    >
                      {removing === method.key ? 'Removing' : 'Remove'}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          {open.length > 0 ? (
            <section aria-label="Add a way to sign in" className="flex flex-col gap-3">
              <Heading title="Add a way to sign in" about="A second way keeps your account reachable if one is lost." />
              <div className="grid gap-2 md:grid-cols-2">
                {open.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => link(kind)}
                    className="group flex items-center gap-3 rounded-control bg-surface p-3 text-left inset-ring inset-ring-line transition duration-200 ease-ui hover:bg-raised hover:inset-ring-line-hover"
                  >
                    <ProviderMark kind={kind} size="lg" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="font-medium text-white">{PROVIDER[kind].label}</span>
                      <span className="truncate text-fg-soft text-meta">{PROVIDER[kind].about}</span>
                    </span>
                    <Plus
                      aria-hidden
                      className="size-4 shrink-0 text-fg-soft transition-colors group-hover:text-white"
                    />
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {telegramBot ? (
            <section aria-label="Telegram alerts" className="flex flex-col gap-3">
              <Heading title="Telegram alerts" about="Get your alerts in a Telegram chat. The bot never moves funds." />
              <TelegramLink />
            </section>
          ) : null}

          <section aria-label="Where you are signed in" className="flex flex-col gap-3">
            <Heading title="Where you are signed in" about="End a session you do not recognise." />
            <SessionList />
          </section>

          <section
            aria-label="Coming next"
            className="flex items-start gap-3 rounded-control bg-surface p-4 inset-ring inset-ring-line"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-fill-3 text-fg-soft">
              <ShieldCheck aria-hidden className="size-4.5" />
            </span>
            <span className="flex flex-col gap-1">
              <span className="flex items-center gap-2 font-medium text-white">
                Trading permission
                <span className="rounded-pill bg-fill-3 px-1.5 py-0.5 text-caps text-fg-soft">Soon</span>
              </span>
              <span className="text-fg-soft text-meta">Choose what Invictus may sign for you.</span>
            </span>
          </section>
        </div>
      </TabsContent>
    </Tabs>
  );
}
