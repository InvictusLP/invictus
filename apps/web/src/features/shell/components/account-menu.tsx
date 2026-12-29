'use client';

import { Gift, LogOut, Settings, Shield, UserRound, Wallet } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip } from '@/components/ui/tooltip';
import { useMediaQuery } from '@/hooks';
import { routes } from '@/lib/routes';
import { preloadSignIn, useAuth } from '@/providers/auth';
import { AccountAvatar } from './account-avatar';
import type { AccountView } from './account-dialog';

const loadAccount = () => import('./account-dialog');
const loadSettings = () => import('./settings-dialog');
const AccountDialog = dynamic(() => import('./account-dialog').then((module) => module.AccountDialog));
const SettingsDialog = dynamic(() => import('./settings-dialog').then((module) => module.SettingsDialog));

/**
 * The account at the right end of the top bar. Before sign-in it is "Sign in", red like "Launch App" on the landing
 * site, which opens the vendor's dialog: web3 wallets, Telegram, the OAuth providers and email
 * (without the vendor in the build, the demo account). Signed in it is the user's picture, which opens their menu:
 * Profile, Security, Wallets, Rewards, Settings and Sign out. No address to copy.
 */
export function AccountMenu({ onSignIn }: { onSignIn?: (signIn: () => void) => void }) {
  const auth = useAuth();
  const router = useRouter();
  const wide = useMediaQuery('(width >= 1024px)');
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!wide) setMenuOpen(false);
  }, [wide]);
  const [view, setView] = useState<AccountView | null>(null);
  const [settings, setSettings] = useState(false);

  if (auth.status === 'loading')
    return (
      <span role="status" aria-label="Reading your session">
        <Skeleton circle className="size-9" />
      </span>
    );
  if (auth.status === 'signed-out')
    return (
      <Button
        variant="commit"
        onFocus={preloadSignIn}
        onPointerEnter={preloadSignIn}
        size="lg"
        onClick={() => {
          if (onSignIn) onSignIn(auth.signIn);
          else auth.signIn();
        }}
      >
        Sign in
      </Button>
    );

  const { account } = auth;
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip content={account.name}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Account of ${account.name}`}
              className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full transition duration-200 ease-ui hover:brightness-110 data-[state=open]:ring-2 data-[state=open]:ring-accent/60"
            >
              <AccountAvatar account={account} size="sm" />
            </button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-64">
          <div className="flex items-center gap-3 px-2.5 pt-2 pb-2.5">
            <AccountAvatar account={account} size="sm" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium text-white">{account.name}</span>
              <span className="truncate text-fg-dim text-meta">
                {account.handle ?? `Signed in with ${account.method}`}
              </span>
            </span>
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem onFocus={loadAccount} onPointerEnter={loadAccount} onSelect={() => setView('profile')}>
            <UserRound aria-hidden />
            Profile
          </DropdownMenuItem>
          <DropdownMenuItem onFocus={loadAccount} onPointerEnter={loadAccount} onSelect={() => setView('security')}>
            <Shield aria-hidden />
            Security
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => router.push(`${routes.portfolio}?tab=wallets`)}>
            <Wallet aria-hidden />
            Wallets
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => router.push(routes.rewards)}>
            <Gift aria-hidden />
            Rewards
          </DropdownMenuItem>
          <DropdownMenuItem onFocus={loadSettings} onPointerEnter={loadSettings} onSelect={() => setSettings(true)}>
            <Settings aria-hidden />
            Settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger onSelect={() => void auth.signOut()}>
            <LogOut aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {view ? <AccountDialog view={view} onViewChange={setView} /> : null}
      {settings ? <SettingsDialog open={settings} onOpenChange={setSettings} /> : null}
    </>
  );
}
