import { useCallback, useState } from 'react';

/**
 * The pages of a list read by cursor: the cursor of each page gone through, and of the one after it once the API
 * gave it. A page is opened by its own cursor, never by counting rows (DESIGN.md 7, Tables, footer).
 */
export const useCursorPages = () => {
  // The cursor of page 1 is none; the cursor of page n + 1 is the `nextCursor` that page n gave.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState(1);
  /** What the page on screen says comes after it. */
  const learn = useCallback(
    (shown: number, next: string | null) =>
      setCursors((known) => {
        if (next === null || known[shown] === next) return known;
        const copy = known.slice(0, shown + 1);
        copy[shown] = next;
        return copy;
      }),
    [],
  );
  return {
    page,
    cursor: cursors[page - 1] ?? null,
    /** The last page that can be opened: the ones gone through and the next, when there is one. */
    last: cursors.length,
    go: (target: number) => target >= 1 && target <= cursors.length && setPage(target),
    learn,
  };
};
