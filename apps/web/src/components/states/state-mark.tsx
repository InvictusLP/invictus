import { Lock, type LucideIcon } from 'lucide-react';

/** The picture of a state: the icon of the view, with a lock on it while the view needs a session. */
export function StateMark({ Icon, locked = false }: { Icon: LucideIcon; locked?: boolean }) {
  return (
    <span
      aria-hidden
      className="relative flex size-12 shrink-0 items-center justify-center rounded-full bg-surface text-fg-soft inset-ring inset-ring-line"
    >
      <Icon className="size-5" />
      {locked ? (
        <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-raised text-fg inset-ring inset-ring-line">
          <Lock className="size-3" />
        </span>
      ) : null}
    </span>
  );
}
