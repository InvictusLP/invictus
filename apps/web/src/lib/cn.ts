import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The names of our own type scale, radii and shadow (globals.css). Without them a size such as `text-body` would be
// read as a colour, and would be dropped when a real colour such as `text-white` follows it.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['caps', 'meta', 'head', 'num', 'body', 'pair', 'title', 'display'],
      radius: ['tag', 'seg', 'control', 'input', 'frame', 'panel', 'card', 'pill'],
      shadow: ['commit', 'float'],
    },
  },
});

/** Joins class names; when two set the same property, the later one wins, so a caller can adjust a primitive. */
export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));
