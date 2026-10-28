import type { ReactNode } from 'react';
import { Tooltip } from '@/components/ui/tooltip';

type DataValueProps =
  | { state: 'fresh'; children: ReactNode }
  | { state: 'stale'; children: ReactNode; age: string }
  | { state: 'unavailable'; reason: string }
  | { state: 'unknown' };

/**
 * A value in the state it was delivered in (DESIGN.md 8). A missing value is never a zero: `unavailable` is an em
 * dash with the reason, `unknown` is the word, and a `stale` value carries its age.
 */
export function DataValue(props: DataValueProps) {
  switch (props.state) {
    case 'fresh':
      return <span className="num whitespace-nowrap font-medium text-white">{props.children}</span>;
    case 'stale':
      return (
        <span className="num inline-flex items-baseline gap-1.5 whitespace-nowrap text-fg-muted">
          {props.children}
          <span className="text-fg-dim text-meta">{props.age} ago</span>
        </span>
      );
    case 'unavailable':
      return (
        <Tooltip content={props.reason}>
          <span className="num text-fg-dim" role="img" aria-label={`Unavailable: ${props.reason}`}>
            —
          </span>
        </Tooltip>
      );
    case 'unknown':
      return <span className="text-fg-dim">Unknown</span>;
  }
}
