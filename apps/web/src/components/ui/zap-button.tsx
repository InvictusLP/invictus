'use client';

import { Zap } from 'lucide-react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { formatUsdWhole } from '@/lib/format';
import type { ZapSize } from '@/lib/preference-values';

const BUTTON_SIZE = { small: 'zapSm', medium: 'zap', large: 'zapLg', ultra: 'zapUltra' } as const;
const variantOf = (size: ZapSize) => (size === 'ultra' ? 'zapBare' : 'zap');

/** The amount beside the bolt: large and ultra show it at once; the others open to it when pointed at, focused or held. */
function ZapAmount({ size, amountUsd, open }: { size: ZapSize; amountUsd: number; open: boolean }) {
  const amount = formatUsdWhole(amountUsd);
  if (size === 'large' || size === 'ultra')
    return <span className="num relative">{amountUsd > 0 ? amount : 'Zap'}</span>;
  return (
    <span
      data-open={open}
      className="num relative -ml-1.5 max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-250 ease-ui group-hover/zap:ml-0 group-hover/zap:max-w-24 group-hover/zap:opacity-100 group-focus-visible/zap:ml-0 group-focus-visible/zap:max-w-24 group-focus-visible/zap:opacity-100 data-[open=true]:ml-0 data-[open=true]:max-w-24 data-[open=true]:opacity-100"
    >
      {amount}
    </span>
  );
}

/** The button as it looks in a pool row, drawn and not pressable: the preview of the setting of its size. */
export function ZapPreview({ size, amountUsd }: { size: ZapSize; amountUsd: number }) {
  return (
    <span aria-hidden className={cn(buttonVariants({ variant: variantOf(size), size: BUTTON_SIZE[size] }))}>
      <Zap className="relative text-accent" />
      <ZapAmount size={size} amountUsd={amountUsd} open={false} />
    </span>
  );
}

/** How long the button is held before the zap starts: long enough to stop a slip, short enough not to be waited for. */
const HOLD_MS = 600;
const isHoldKey = (event: KeyboardEvent) => event.key === 'Enter' || event.key === ' ';

/**
 * The fast path into a pool. It is held, not clicked, so a slip of the pointer in a dense list starts nothing: the
 * button fills from the left while it is held, and letting go before it is full cancels. Enter or Space held does the
 * same. Once full it submits the saved zap amount and follows its operation across navigation.
 * With the hold turned off, one press starts it. The pool list and search share this control.
 */
type ZapButtonProps = {
  href: Route;
  amountUsd: number;
  /** Where the zap goes, for a place that must do something first, such as the search closing itself. */
  onGo?: (href: Route) => void;
  /** Called as the zap goes, for example to remember the pool as viewed. */
  onZap?: () => void;
  /**
   * The user's size (a setting). `ultra` fills its column with the bolt and the amount at once, so nothing opens:
   * a press is only the hold.
   */
  size?: ZapSize;
  /** Whether it is held before it goes (a setting, on by default); off, one press or one key goes at once. */
  hold?: boolean;
};

export function ZapButton({ href, amountUsd, onGo, onZap, size = 'medium', hold = true }: ZapButtonProps) {
  const router = useRouter();
  const go = () => {
    onZap?.();
    if (onGo) onGo(href);
    else router.push(href);
  };
  const [holding, setHolding] = useState(false);
  const fill = useRef<HTMLSpanElement>(null);
  const run = useRef<Animation | null>(null);
  const keyDown = useRef(false);

  const cancel = () => {
    run.current?.cancel();
    run.current = null;
    setHolding(false);
  };
  const start = () => {
    if (!hold || run.current || !fill.current) return;
    setHolding(true);
    // The rest state is `scale: 0 1` (the class `scale-x-0`), so the animation moves `scale`, not `transform`.
    // The fill is the clock: the zap starts when it is full. It is feedback, so it runs at its own pace whatever the
    // user's setting for motion is.
    const animation = fill.current.animate([{ scale: '0 1' }, { scale: '1 1' }], {
      duration: HOLD_MS,
      easing: 'linear',
    });
    run.current = animation;
    animation.onfinish = () => {
      cancel();
      go();
    };
  };
  useEffect(() => () => run.current?.cancel(), []);

  const onKeyDown = (event: KeyboardEvent) => {
    // Without the hold, Enter and Space press the button as on any other, and its click goes.
    if (!isHoldKey(event) || !hold) return;
    // Space would scroll the list, and a held key repeats.
    event.preventDefault();
    keyDown.current = true;
    if (!event.repeat) start();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (!isHoldKey(event) || !hold) return;
    event.preventDefault();
    keyDown.current = false;
    cancel();
  };
  // A click that came from neither the pointer nor a key was made by an assistive technology, which cannot hold a
  // button: it starts the zap at once.
  const onClick = (event: MouseEvent) => {
    if (!hold || (event.detail === 0 && !keyDown.current)) go();
  };

  const amount = formatUsdWhole(amountUsd);
  const verb = hold ? 'Hold to zap' : 'Zap';
  const name = amountUsd > 0 ? `${verb} ${amount}` : verb;
  return (
    <Tooltip content={name}>
      <Button
        variant={variantOf(size)}
        size={BUTTON_SIZE[size]}
        aria-label={name}
        className="relative z-20 touch-none overflow-hidden"
        onPointerDown={(event) => event.button === 0 && start()}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={() => {
          keyDown.current = false;
          cancel();
        }}
        onClick={onClick}
      >
        {/* How far the hold has come. Empty at rest; it falls back at once when the hold ends. */}
        <span ref={fill} aria-hidden className="absolute inset-0 origin-left scale-x-0 bg-accent/45" />
        <Zap aria-hidden className="relative text-accent" />
        <ZapAmount size={size} amountUsd={amountUsd} open={holding} />
        <span role="status" className="sr-only">
          {holding ? 'Holding. Keep holding to zap.' : ''}
        </span>
      </Button>
    </Tooltip>
  );
}
