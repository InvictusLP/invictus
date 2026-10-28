'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/cn';

/** The utility that draws each pattern of dots (globals.css). */
const PATTERN = { halftone: 'halftone', 'dot-grid': 'dot-grid', kpi: 'dot-kpi' } as const;

/**
 * A decoration of dots (`halftone`, `dot-grid`, `dot-kpi`) that lights up around the pointer while the pointer is
 * over the region that holds it, as the dots of the landing site do (owner, 2026-10-15). It is drawn by the `dots-lit`
 * utility; this only tells it where the pointer is. It listens on its parent, since the field itself takes no pointer. A screen
 * that cannot hover never lights it.
 */
export function DotField({ pattern, className }: { pattern: keyof typeof PATTERN; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = ref.current;
    const host = field?.parentElement;
    if (!field || !host || !window.matchMedia('(hover: hover)').matches) return;
    let frame = 0;
    const move = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      // One write a frame, however often the pointer reports.
      frame = requestAnimationFrame(() => {
        const box = field.getBoundingClientRect();
        field.style.setProperty('--dot-x', `${event.clientX - box.left}px`);
        field.style.setProperty('--dot-y', `${event.clientY - box.top}px`);
        field.dataset.lit = '';
      });
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      delete field.dataset.lit;
    };
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
    };
  }, []);
  return (
    <div ref={ref} aria-hidden className={cn('dots-lit pointer-events-none absolute', PATTERN[pattern], className)} />
  );
}
