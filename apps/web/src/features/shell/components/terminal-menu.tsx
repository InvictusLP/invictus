'use client';

import {
  ArrowLeft,
  ChevronRight,
  Globe,
  LoaderCircle,
  LogOut,
  Menu,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Wallet,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { ContentSkeleton } from '@/components/states/content-skeleton.tsx';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerTrigger } from '@/components/ui/drawer';
import { Skeleton } from '@/components/ui/skeleton';
import { openUpdates } from '@/features/announcements/model/seen';
import { useMediaQuery } from '@/hooks';
import { routes } from '@/lib/routes';
import { preloadSignIn, useAuth } from '@/providers/auth';
import { AccountAvatar } from './account-avatar.tsx';
import type { AccountView } from './account-dialog.tsx';
import { ChainList, useChainSummary } from './chain-selector.tsx';
import { NetworkLine } from './status-bar.tsx';

const AccountContent = dynamic(() => import('./account-dialog.tsx').then((module) => module.AccountContent), {
  loading: () => <ContentSkeleton variant="account" label="Loading your account" />,
});

import { NavLinks } from './nav-links.tsx';

const SettingsContent = dynamic(() => import('./settings-dialog.tsx').then((module) => module.SettingsContent), {
  loading: () => <ContentSkeleton variant="settings" label="Loading settings" />,
});
const ResetSettingsButton = dynamic(() => import('./settings-dialog.tsx').then((module) => module.ResetSettingsButton));
const PrioritySetting = dynamic(() => import('./settings-controls').then((module) => module.PrioritySetting));
const SlippageSetting = dynamic(() => import('./settings-controls').then((module) => module.SlippageSetting));
const SwapSlippageSetting = dynamic(() => import('./settings-controls').then((module) => module.SwapSlippageSetting));
const ZapRangeSetting = dynamic(() => import('./settings-controls').then((module) => module.ZapRangeSetting));

type View = 'home' | AccountView | 'settings' | 'chains' | 'trading';
const TITLE: Record<View, string> = {
  home: 'Menu',
  profile: 'Your profile',
  security: 'Security & sign-in',
  settings: 'Settings',
  chains: 'Chains',
  trading: 'Trading',
};
const ROW =
  'flex min-h-12 w-full items-center gap-3 rounded-control px-3 py-3 text-left text-fg transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white';

/** Touch navigation and account views share one drawer; vendor dialogs open only after it releases focus. */
export function TerminalMenu() {
  const auth = useAuth();
  const wide = useMediaQuery('(width >= 1024px)');
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>('home');
  const [leaving, setLeaving] = useState(false);
  const [failure, setFailure] = useState(false);
  // Signing out asks once more first: it is a way out, and a tap near the foot of a phone is easily a stray one.
  const [confirming, setConfirming] = useState(false);
  const afterClose = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (wide) setOpen(false);
  }, [wide]);
  useEffect(() => {
    if (auth.status !== 'signed-in' && (view === 'profile' || view === 'security')) setView('home');
  }, [auth.status, view]);
  const handOff = (action: () => void) => {
    afterClose.current = action;
    setOpen(false);
  };
  const signOut = async () => {
    if (auth.status !== 'signed-in' || leaving) return;
    setLeaving(true);
    setFailure(false);
    try {
      await auth.signOut();
      setConfirming(false);
      setOpen(false);
    } catch {
      setFailure(true);
    } finally {
      setLeaving(false);
    }
  };
  const footer =
    view === 'settings' ? (
      <ResetSettingsButton />
    ) : view === 'home' ? (
      <div className="flex w-full flex-col gap-3">
        {/* The gas and the round trip, which the hidden status bar shows on a wider screen. */}
        <NetworkLine />
        {auth.status === 'signed-in' && confirming ? (
          <div className="flex flex-col gap-2 pt-1">
            <p className="px-3 text-fg-soft text-meta">Sign out of Invictus on this device?</p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="quiet" size="touchFull" disabled={leaving} onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="touchFull"
                disabled={leaving}
                aria-busy={leaving}
                onClick={() => void signOut()}
              >
                {leaving ? <LoaderCircle aria-hidden className="animate-spin" /> : <LogOut aria-hidden />}
                {leaving ? 'Signing out' : 'Sign out'}
              </Button>
            </div>
          </div>
        ) : auth.status === 'signed-in' ? (
          <Button variant="dangerQuiet" size="touchFull" onClick={() => setConfirming(true)}>
            <LogOut aria-hidden />
            Sign out
          </Button>
        ) : null}
        {failure ? (
          <p role="alert" className="px-3 text-meta text-neg">
            Sign out failed. Please try again.
          </p>
        ) : null}
      </div>
    ) : undefined;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setView('home');
          setFailure(false);
          setConfirming(false);
        }
      }}
    >
      <DrawerTrigger asChild>
        <button
          type="button"
          aria-label="Terminal menu"
          className="order-last flex size-11 shrink-0 items-center justify-center rounded-control text-fg lg:hidden"
        >
          <Menu aria-hidden className="size-5" />
        </button>
      </DrawerTrigger>
      <DrawerContent
        data-terminal-menu
        title={TITLE[view]}
        description="Navigate the terminal, manage your account and adjust your preferences."
        leading={
          view !== 'home' ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-11"
              aria-label="Back to menu"
              onClick={() => setView('home')}
            >
              <ArrowLeft aria-hidden />
            </Button>
          ) : undefined
        }
        footer={footer}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        onCloseAutoFocus={(event) => {
          const action = afterClose.current;
          if (!action) return;
          event.preventDefault();
          afterClose.current = null;
          requestAnimationFrame(action);
        }}
      >
        {view === 'home' ? (
          <>
            <section aria-label="Your account" className="px-4 pt-4">
              {auth.status === 'loading' ? (
                <div role="status" aria-label="Reading your session" className="flex min-h-16 items-center gap-3 px-3">
                  <Skeleton circle className="size-9" />
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-3 w-40" />
                  </div>
                </div>
              ) : auth.status === 'signed-out' ? (
                <div className="flex flex-col gap-3 rounded-control p-4 inset-ring inset-ring-line-soft">
                  <div className="flex flex-col gap-1">
                    <h2 className="font-semibold text-pair text-white">Sign in to your terminal</h2>
                    <p className="text-fg-soft text-meta">Manage your positions, wallets and rewards in one place.</p>
                  </div>
                  <Button
                    variant="commit"
                    onFocus={preloadSignIn}
                    onPointerEnter={preloadSignIn}
                    size="touchFull"
                    onClick={() => handOff(auth.signIn)}
                  >
                    Sign in
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  aria-label="Your profile"
                  className="flex min-h-16 w-full items-center gap-3 rounded-control px-3 py-2.5 text-left inset-ring inset-ring-line-soft transition-colors duration-200 ease-ui hover:bg-fill-2"
                  onClick={() => setView('profile')}
                >
                  <AccountAvatar account={auth.account} size="sm" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-semibold text-white">{auth.account.name}</span>
                    <span className="truncate text-fg-dim text-meta">
                      {auth.account.handle ?? `Signed in with ${auth.account.method}`}
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
                </button>
              )}
            </section>
            {/* Where to go first: the pages, as tiles, before anything to set. */}
            <div className="px-4 pt-4">
              <NavLinks mobile onNavigate={() => setOpen(false)} />
            </div>
            {/* The top bar's chain filter and quick settings, which a phone's bar has no room for,
                with the rest of the settings beside them. */}
            <MenuGroup label="Preferences">
              <button type="button" className={ROW} onClick={() => setView('chains')}>
                <Globe aria-hidden className="size-5 text-fg-soft" />
                <span className="flex-1 font-medium">Chains</span>
                <Suspense fallback={null}>
                  <ChainValue />
                </Suspense>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
              </button>
              <button type="button" className={ROW} onClick={() => setView('trading')}>
                <SlidersHorizontal aria-hidden className="size-5 text-fg-soft" />
                <span className="flex-1 font-medium">Trading</span>
                <span className="truncate text-fg-dim text-meta">Slippage, speed</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
              </button>
              <button type="button" className={ROW} onClick={() => setView('settings')}>
                <Settings aria-hidden className="size-5 text-fg-soft" />
                <span className="flex-1 font-medium">Settings</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
              </button>
            </MenuGroup>
            {auth.status === 'signed-in' ? (
              <MenuGroup label="Account">
                <Link
                  prefetch={false}
                  href={`${routes.portfolio}?tab=wallets`}
                  className={ROW}
                  onClick={() => setOpen(false)}
                >
                  <Wallet aria-hidden className="size-5 text-fg-soft" />
                  <span className="flex-1 font-medium">Wallets</span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
                </Link>
                <button type="button" className={ROW} onClick={() => setView('security')}>
                  <Shield aria-hidden className="size-5 text-fg-soft" />
                  <span className="flex-1 font-medium">Security & sign-in</span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
                </button>
              </MenuGroup>
            ) : null}
            <MenuGroup label="More">
              <button type="button" className={ROW} onClick={() => handOff(openUpdates)}>
                <Sparkles aria-hidden className="size-5 text-fg-soft" />
                <span className="flex-1 font-medium">What's new</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-dim" />
              </button>
            </MenuGroup>
          </>
        ) : view === 'chains' ? (
          <Suspense fallback={null}>
            <ChainList />
          </Suspense>
        ) : view === 'trading' ? (
          <div className="@container min-h-0 divide-y divide-line-soft">
            <SlippageSetting />
            <SwapSlippageSetting />
            <PrioritySetting />
            <ZapRangeSetting />
          </div>
        ) : view === 'settings' ? (
          <div className="flex h-full min-h-0 flex-col">
            <SettingsContent compact />
          </div>
        ) : (
          <AccountContent view={view} onViewChange={setView} onLink={handOff} />
        )}
      </DrawerContent>
    </Drawer>
  );
}

/** A titled list of rows of the menu's home. */
function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col px-4 pt-5 last:pb-4">
      <h3 className="px-3 pb-1.5 text-caps text-fg-dim">{label}</h3>
      <div className="flex flex-col rounded-control inset-ring inset-ring-line-soft p-1">{children}</div>
    </section>
  );
}

/** What the chain filter is set to, beside its row. */
function ChainValue() {
  return <span className="truncate text-fg-dim text-meta">{useChainSummary()}</span>;
}
