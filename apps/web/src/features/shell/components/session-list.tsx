'use client';

import { Laptop } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { notices } from '@/components/ui/toast';
import { formatAge } from '@/lib/format';
import { useEndSessions, useSessions } from '../hooks/use-sessions';

/** Where the account is signed in, with a way to end each other session or all of them; this device is marked. */
export function SessionList() {
  const sessions = useSessions();
  const { one, others } = useEndSessions();
  const busy = one.isPending || others.isPending;
  const end = (run: () => Promise<unknown>, done: string, failed: string) =>
    run().then(
      () => notices.accountUpdated(done),
      () => notices.accountFailed(failed),
    );

  if (sessions.isPending) return <p className="text-fg-soft text-meta">Reading your sessions</p>;
  if (sessions.isError)
    return <p className="text-fg-soft text-meta">Your sessions could not be read. Try again later.</p>;
  const { sessions: list, asOf } = sessions.data;
  const elsewhere = list.filter((session) => !session.current);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {list.map((session) => (
          <li
            key={session.id}
            className="flex items-center gap-3 rounded-control bg-surface px-3 py-2.5 inset-ring inset-ring-line"
          >
            <Laptop aria-hidden className="size-4.5 shrink-0 text-fg-soft" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2 font-medium text-white">
                <span className="truncate">{session.device}</span>
                {session.current ? (
                  <span className="rounded-pill bg-pos/12 px-1.5 py-0.5 font-medium text-caps text-pos">
                    This device
                  </span>
                ) : null}
              </span>
              <span className="truncate text-fg-soft text-meta">
                {session.region ?? 'Region unknown'} ·{' '}
                {session.current ? 'active now' : `seen ${formatAge(asOf - session.lastSeenAt)} ago`}
              </span>
            </span>
            {session.current ? null : (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void end(() => one.mutateAsync(session.id), 'Session ended', 'The session was not ended')
                }
              >
                End
              </Button>
            )}
          </li>
        ))}
      </ul>
      {elsewhere.length > 0 ? (
        <Button
          variant="chip"
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => void end(() => others.mutateAsync(), 'Other sessions ended', 'The sessions were not ended')}
        >
          End all other sessions
        </Button>
      ) : null}
    </div>
  );
}
