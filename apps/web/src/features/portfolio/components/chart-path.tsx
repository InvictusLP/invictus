'use client';

import { type ComponentProps, useLayoutEffect, useRef } from 'react';

/** Morph updates with the native renderer; resize and missing-data boundaries change immediately. */
export function ChartPath({ d, geometryKey, ...props }: ComponentProps<'path'> & { d: string; geometryKey: string }) {
  const ref = useRef<SVGPathElement>(null);
  const previous = useRef<{ d: string; geometryKey: string } | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = { d, geometryKey };
    if (!from || from.d === d || from.geometryKey !== geometryKey || !ref.current) return;
    if (from.d.replace(/[^MLZ]/g, '') !== d.replace(/[^MLZ]/g, '')) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !CSS.supports('d', 'path("M0,0 L1,1")')) return;
    const animation = ref.current.animate([{ d: `path("${from.d}")` }, { d: `path("${d}")` }], {
      duration: 240,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
    });
    return () => animation.cancel();
  }, [d, geometryKey]);
  return <path ref={ref} d={d} {...props} />;
}
