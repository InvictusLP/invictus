import type { HandleKind, HandleState } from '@/internal/schemas/private';
import { cn } from '@/lib/cn';
import { problemOf } from '../hooks/use-handles';

const SAID: Record<HandleState | 'checking', string> = {
  checking: 'Checking…',
  available: 'Free to claim. The first to save it takes it',
  yours: 'This is yours already',
  taken: 'Taken by someone else',
  reserved: 'Kept for Invictus',
  invalid: '',
};

/**
 * The line under a name being typed: what a claim of it would meet now, the claim's own refusal once it was sent,
 * and otherwise `hint`. A refusal or a name that cannot be claimed reads red; a free one green.
 */
export function HandleStatus({
  kind,
  value,
  state,
  refused,
  hint,
}: {
  kind: HandleKind;
  value: string;
  state: HandleState | 'checking' | null;
  refused: string | null;
  hint: string;
}) {
  const bad = refused !== null || state === 'taken' || state === 'reserved' || state === 'invalid';
  const text = refused ?? (state === 'invalid' ? problemOf(kind, value) : state === null ? null : SAID[state]) ?? hint;
  return (
    <p
      aria-live="polite"
      className={cn('text-meta', bad ? 'text-neg' : state === 'available' ? 'text-pos' : 'text-fg-soft')}
    >
      {text}
    </p>
  );
}
