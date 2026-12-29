import type { ReactNode } from 'react';
import { OperationWatcher } from '@/features/actions';
import { AlertCenter } from '@/features/alerts/components/alert-center';
import { RangeAlerts } from '@/features/positions/components/range-alerts';
import { AppFrame } from '@/features/shell/components/frame';

// Every page of the terminal sits inside the application frame. The alert center connects the inbox to the settings
// and the toasts; the range alerts watch the positions from every page and raise into it; the operation watcher reads
// every operation the user sent until it is final, from every page.
export default function TerminalLayout({ children }: { children: ReactNode }) {
  return (
    <AppFrame>
      <AlertCenter />
      <RangeAlerts />
      <OperationWatcher />
      {children}
    </AppFrame>
  );
}
