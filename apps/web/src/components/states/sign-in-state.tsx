'use client';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { preloadSignIn, useAuth } from '@/providers/auth';
import { StateMark } from './state-mark.tsx';
import { VIEWS, type ViewKey } from './views.ts';

/** An account has not been requested yet. Never disguise a signed-out session as an endless load. */
export function SignInState({ context, compact = false }: { context: ViewKey; compact?: boolean }) {
  const auth = useAuth();
  const { Icon, title } = VIEWS[context];
  return (
    <section
      className={cn(
        'content-enter flex flex-1 flex-col items-center justify-center px-5 text-center',
        compact ? 'gap-3 py-4' : 'min-h-80 gap-5 py-16',
      )}
    >
      <StateMark Icon={Icon} locked />
      <h2 className={cn('font-semibold text-white', compact ? 'text-body' : 'text-pair')}>{title}</h2>
      <Button
        // Beside a pool's own red button, this one stays quiet.
        variant={compact ? 'quiet' : 'commit'}
        size={compact ? 'lg' : 'touch'}
        onFocus={preloadSignIn}
        onPointerEnter={preloadSignIn}
        onClick={() => {
          if (auth.status === 'signed-out') auth.signIn();
        }}
      >
        Sign in
      </Button>
    </section>
  );
}
