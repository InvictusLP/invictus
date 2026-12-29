'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { routes } from '@/lib/routes';
import { preloadSignIn, useAuth } from '@/providers/auth';

const copyFor = (context: string) => {
  const name = context.toLowerCase();
  if (name.includes('reward'))
    return {
      title: 'Your rewards start here',
      detail: 'Sign in to view your tier, cashback, and referral rewards.',
    };
  if (name.includes('position'))
    return {
      title: 'Your positions, in one place',
      detail: 'Sign in to manage your liquidity, collect fees, and adjust your ranges.',
    };
  if (name.includes('order'))
    return {
      title: 'Your orders in this pool',
      detail: 'Sign in to see your limit orders here.',
    };
  if (name.includes('history'))
    return {
      title: 'Your history in this pool',
      detail: 'Sign in to see your zaps, position actions and limit orders here, step by step.',
    };
  if (name.includes('wallet'))
    return {
      title: 'Bring your wallets together',
      detail: 'Sign in to view your balances and manage your connected wallets.',
    };
  return {
    title: 'See how your liquidity performs',
    detail: 'Sign in to follow your balances, earnings, and performance across wallets.',
  };
};

/** An account has not been requested yet. Never disguise a signed-out session as an endless load. */
export function SignInState({ context, compact = false }: { context: string; compact?: boolean }) {
  const auth = useAuth();
  const { title, detail } = copyFor(context);
  return (
    <section
      className={cn(
        'content-enter flex flex-1 flex-col items-center justify-center px-5 text-center',
        compact ? 'py-8' : 'min-h-80 py-16',
      )}
    >
      {!compact ? <h2 className="max-w-96 font-semibold text-pair text-white">{title}</h2> : null}
      <p className={cn('max-w-80 text-body text-fg-soft', !compact && 'mt-2')}>{detail}</p>
      {!compact ? (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Button
            variant="commit"
            onFocus={preloadSignIn}
            onPointerEnter={preloadSignIn}
            size="touch"
            onClick={() => {
              if (auth.status === 'signed-out') auth.signIn();
            }}
          >
            Sign in
          </Button>
          <Button asChild variant="quiet" size="touch">
            <Link prefetch={false} href={routes.discover}>
              Explore pools
            </Link>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
