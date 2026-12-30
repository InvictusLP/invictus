import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { StateMark } from './state-mark.tsx';

/** Nothing to show: the icon of what is missing, a few words, and the next action when there is one. */
export function EmptyState({ children, icon, action }: { children: ReactNode; icon?: LucideIcon; action?: ReactNode }) {
  return (
    <div className="content-enter flex flex-1 flex-col items-center justify-center gap-4 px-5 py-16 text-center">
      {icon ? <StateMark Icon={icon} /> : null}
      <p className="max-w-sm text-fg-soft">{children}</p>
      {action}
    </div>
  );
}
