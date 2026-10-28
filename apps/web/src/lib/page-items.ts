/**
 * The page numbers to draw for a current page and the last page that can be reached: at most five in a row, with the
 * current page in the middle where it can be. A list read by cursor can reach the pages gone through and the one
 * after the current page, so it starts as `1 2` and grows as it is walked.
 */
export const pageItems = (current: number, last: number): number[] => {
  const first = Math.max(1, Math.min(current - 2, last - 4));
  return Array.from({ length: Math.min(5, last) }, (_, index) => first + index);
};
