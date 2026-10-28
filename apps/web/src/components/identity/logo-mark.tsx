import { cn } from '@/lib/cn';

/** The Invictus mark, in the brand red. It stands alone: no wordmark beside it (DESIGN.md 7, Top bar). */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      role="img"
      aria-label="Invictus"
      className={cn('size-6 shrink-0 fill-accent', className)}
    >
      <path d="M50 3 L63 15 L63 22 L56.5 27 L56.5 58 C56.5 71 67 80 81 93 C69 91 58 85 50 73 C42 85 31 91 19 93 C33 80 43.5 71 43.5 58 L43.5 27 L37 22 L37 15 Z" />
      <path d="M38.5 38 C39 46 39.5 52 38.5 57 C28 62 16 67 13 77 C12 81 13.5 84 16 86 C7 83 1.5 78 1.5 71 C2.5 59 22 52 38.5 38 Z" />
      <path d="M61.5 38 C61 46 60.5 52 61.5 57 C72 62 84 67 87 77 C88 81 86.5 84 84 86 C93 83 98.5 78 98.5 71 C97.5 59 78 52 61.5 38 Z" />
    </svg>
  );
}
