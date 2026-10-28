'use client';

import { useEffect, useRef } from 'react';

/** How far the light around the pointer reaches, in pixels. */
const REACH = 150;
/** The grid of the dots, and how much brighter and larger a dot grows under the pointer. */
const GRID = 22;
const BOOST = 3.5;
const SWELL = 0.5;

/**
 * How strong the ring of dots is at a point, from 0 to 1: empty in the middle, behind what the ring frames, rising to
 * full and fading out at its edge. `x` and `y` are a part of the width and the height.
 */
const ring = (x: number, y: number, width: number, height: number) => {
  const q = Math.hypot((x - width * 0.5) / (width * 0.62), (y - height * 0.42) / (height * 0.62));
  return q < 0.22 ? 0 : q < 0.56 ? (q - 0.22) / 0.34 : q < 0.92 ? 1 - (q - 0.56) / 0.36 : 0;
};

type Dot = (x: number, y: number, radius: number, alpha: number) => void;

/** Every dot of the field inside a box, at its own strength. */
const paint = (dot: Dot, width: number, height: number, box = { x0: 0, y0: 0, x1: width, y1: height }) => {
  const offset = (width % GRID) / 2;
  const fromY = Math.max(0, Math.floor((box.y0 - GRID / 2) / GRID));
  const fromX = Math.max(0, Math.floor((box.x0 - offset) / GRID));
  for (let y = GRID / 2 + fromY * GRID; y < Math.min(height, box.y1); y += GRID)
    for (let x = offset + fromX * GRID; x < Math.min(width, box.x1); x += GRID)
      dot(x, y, 1.1, 0.14 * ring(x, y, width, height));
};

/** The colour of the dots: the theme's strongest text (`--color-white`), read when they are drawn. */
const ink = () => getComputedStyle(document.documentElement).getPropertyValue('--color-white').trim() || 'white';

/**
 * The ring of halftone dots of the landing site's hero (`src/components/hero/hero-dots.tsx` of invictus-landing, read
 * on 2026-10-15), to fill the room around what it frames (owner, 2026-10-15: the empty sides of Rewards). The field is
 * painted once per size on one canvas; a small second canvas follows the pointer and repaints only the dots under it,
 * brighter and a little larger, so hovering never repaints the whole field. A screen that cannot hover, or a user who
 * asked for less motion, sees the field without the light. It takes no pointer: it listens on its parent.
 */
export function HeroDots() {
  const field = useRef<HTMLCanvasElement>(null);
  const spot = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = field.current;
    const light = spot.current;
    const host = canvas?.parentElement;
    const ctx = canvas?.getContext('2d');
    const lightCtx = light?.getContext('2d');
    if (!canvas || !light || !host || !ctx || !lightCtx) return;
    const ratio = () => Math.min(2, window.devicePixelRatio || 1);
    let width = 0;
    let height = 0;
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;

    const draw = () => {
      const scale = ratio();
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) return;
      canvas.width = width * scale;
      canvas.height = height * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = ink();
      paint(
        (x, y, radius, alpha) => {
          if (alpha <= 0.004) return;
          ctx.globalAlpha = Math.min(1, alpha);
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        },
        width,
        height,
      );
      ctx.globalAlpha = 1;
      light.width = 2 * REACH * scale;
      light.height = 2 * REACH * scale;
    };
    let size = '';
    const resized = new ResizeObserver(() => {
      const next = `${canvas.clientWidth}x${canvas.clientHeight}`;
      if (next !== size) {
        size = next;
        draw();
      }
    });
    resized.observe(canvas);
    // A theme gives the dots another colour: the page's strongest text, white on a dark theme, ink on a light one.
    const themed = new MutationObserver(() => draw());
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const glow = () => {
      frame = 0;
      const box = canvas.getBoundingClientRect();
      const x = pointerX - box.left;
      const y = pointerY - box.top;
      // Only where there are dots: the empty middle and the blank edges get no light.
      const strength = Math.min(1, Math.max(0, (ring(x, y, width, height) - 0.2) / 0.4));
      light.dataset.lit = strength > 0.01 ? 'on' : 'off';
      if (strength <= 0.01) return;
      light.style.transform = `translate3d(${x - REACH}px, ${y - REACH}px, 0)`;
      const scale = ratio();
      lightCtx.setTransform(scale, 0, 0, scale, 0, 0);
      lightCtx.clearRect(0, 0, 2 * REACH, 2 * REACH);
      lightCtx.fillStyle = ink();
      paint(
        (dx, dy, radius, alpha) => {
          const distance = Math.hypot(dx - x, dy - y);
          if (distance >= REACH || alpha <= 0.004) return;
          const t = 1 - distance / REACH;
          const ease = t * t * (3 - 2 * t) * strength;
          lightCtx.globalAlpha = Math.min(1, alpha * BOOST * ease);
          lightCtx.beginPath();
          lightCtx.arc(dx - x + REACH, dy - y + REACH, radius * (1 + SWELL * ease), 0, Math.PI * 2);
          lightCtx.fill();
        },
        width,
        height,
        { x0: x - REACH, y0: y - REACH, x1: x + REACH, y1: y + REACH },
      );
    };
    const move = (event: PointerEvent) => {
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (!frame) frame = requestAnimationFrame(glow);
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      light.dataset.lit = 'off';
    };
    const lit =
      window.matchMedia('(hover: hover) and (pointer: fine)').matches &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (lit) {
      host.addEventListener('pointermove', move, { passive: true });
      host.addEventListener('pointerleave', leave);
    }
    return () => {
      themed.disconnect();
      cancelAnimationFrame(frame);
      resized.disconnect();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
    };
  }, []);

  return (
    <>
      <canvas ref={field} aria-hidden className="pointer-events-none absolute inset-0 -z-10 size-full" />
      <canvas
        ref={spot}
        aria-hidden
        data-lit="off"
        className="pointer-events-none absolute top-0 left-0 -z-10 size-75 opacity-0 transition-opacity duration-400 ease-ui data-[lit=on]:opacity-100"
      />
    </>
  );
}
