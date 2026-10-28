import type { ReactNode } from 'react';

/** Nothing to show: one plain sentence, and the next action when there is one. */
export function EmptyState({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="content-enter flex flex-1 flex-col items-center justify-center gap-4 px-5 py-16 text-center">
      <p className="max-w-sm text-fg-soft">{children}</p>
      {action}
    </div>
  );
}
