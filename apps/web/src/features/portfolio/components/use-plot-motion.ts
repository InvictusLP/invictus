'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

/** Keep axes still. Only the data layer moves; polling and pointer readouts never replay an entrance. */
export function usePlotMotion(key: string, geometry: string, baseline: number, ready: boolean, dataKey: string) {
  const ref = useRef<SVGGElement>(null);
  const previous = useRef<{ key: string; geometry: string; dataKey: string; node: SVGGElement } | null>(null);
  const running = useRef<Animation[]>([]);
  const outgoing = useRef<SVGGElement | null>(null);
  const stop = useCallback(() => {
    for (const animation of running.current) animation.cancel();
    running.current = [];
    outgoing.current?.remove();
    outgoing.current = null;
  }, []);
  useLayoutEffect(() => {
    const plot = ref.current;
    if (!ready) previous.current = null;
    if (!plot || !ready) return;
    const before = previous.current;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!before || before.key !== key || before.geometry !== geometry) {
      stop();
      if (!reduced && before?.geometry === geometry && before.key !== key) {
        const old = before.node;
        old.setAttribute('aria-hidden', 'true');
        old.setAttribute('pointer-events', 'none');
        plot.before(old);
        outgoing.current = old;
        const distance = 40;
        const exit = old.animate(
          [
            { transform: 'translateX(0)', opacity: 1 },
            { transform: `translateX(-${distance}px)`, opacity: 0 },
          ],
          { duration: 260, easing: EASE, fill: 'forwards' },
        );
        exit.onfinish = () => {
          old.remove();
          if (outgoing.current === old) outgoing.current = null;
        };
        const growing = before.key.split(':')[0] !== key.split(':')[0];
        running.current.push(
          exit,
          plot.animate(
            [
              {
                transform: `translateX(${distance}px) scaleY(${growing ? 0.02 : 1})`,
                transformOrigin: `0px ${baseline}px`,
                opacity: 0,
              },
              { transform: 'translateX(0) scaleY(1)', transformOrigin: `0px ${baseline}px`, opacity: 1 },
            ],
            { duration: growing ? 620 : 340, easing: EASE },
          ),
        );
      } else if (!reduced && !before) {
        running.current.push(
          plot.animate(
            [
              { opacity: 0, transform: 'scaleY(0.02)', transformOrigin: `0px ${baseline}px` },
              { opacity: 1, transform: 'scaleY(1)', transformOrigin: `0px ${baseline}px` },
            ],
            { duration: 620, easing: EASE },
          ),
        );
      }
    }
    previous.current = { key, geometry, dataKey, node: plot.cloneNode(true) as SVGGElement };
  }, [key, geometry, baseline, ready, dataKey, stop]);
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => {
      if (media.matches) stop();
    };
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
      stop();
      previous.current = null;
    };
  }, [stop]);
  return ref;
}
