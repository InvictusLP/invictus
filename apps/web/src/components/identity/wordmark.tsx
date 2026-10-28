import { LogoMark } from './logo-mark';

/**
 * The Invictus logo with its name, 26px tall: the mark in the theme's accent (owner, 2026-10-23: the logo follows the
 * theme), drawn as `LogoMark`, and the name in white, cut from the brand's own artwork (`/images/logo.webp`, the name
 * at the right of its mark) through a mask, so its letters are the brand's. On a narrow screen, the mark alone.
 */
export function Wordmark() {
  return (
    <span className="flex shrink-0 items-center gap-1">
      <LogoMark className="size-6 lg:size-6.5" />
      <span aria-hidden className="wordmark-name hidden h-6.5 shrink-0 bg-white lg:block" />
    </span>
  );
}
