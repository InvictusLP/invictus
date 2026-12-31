'use client';

import type { OpenPosition } from '@invictus/schemas';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { inbox } from '@/features/alerts/model/inbox';
import { routes } from '@/lib/routes';
import { usePreferences } from '@/providers/preferences';
import { usePositions } from '../hooks/use-positions';

/**
 * Tells the user, on whatever page they are, when a position leaves its range or comes near its edge, as the
 * alerts of the settings ask (DESIGN.md 7, Positions), by raising it into the inbox, which decides whether it is on
 * and shows it. It reads the same list as the positions page, and on that
 * page it asks for nothing of its own. The first answer only sets where each position was; a change is told from
 * the next one on, and a click on the notice opens the positions of that state. It draws nothing.
 */
export function RangeAlerts() {
  const { live } = usePreferences();
  // On the positions page the page reads the list and this only listens. Were it to ask as well, its answer could
  // arrive before the page is hydrated, and the page would then not match the HTML the server sent.
  const { data } = usePositions(live, usePathname().replace(/\/$/, '') !== routes.positions);
  const states = useRef<Map<string, OpenPosition['state']> | null>(null);
  useEffect(() => {
    if (!data) {
      states.current = null;
      return;
    }
    const before = states.current;
    states.current = new Map(data.positions.map((position) => [position.id, position.state]));
    if (!before) return;
    for (const position of data.positions) {
      const was = before.get(position.id);
      if (was === undefined || was === position.state) continue;
      const pair = `${position.pool.base.symbol}/${position.pool.quote.symbol}`;
      const href = `${routes.positions}?state=${position.state}`;
      if (position.state === 'out-of-range') inbox.raise('out-of-range', `${pair} is out of range`, href, position.id);
      // Near an edge is told only on the way out from the middle, not on the way back in from outside.
      if (position.state === 'near-edge' && was === 'in-range')
        inbox.raise('near-edge', `${pair} is near the edge`, href, position.id);
    }
  }, [data]);
  return null;
}
