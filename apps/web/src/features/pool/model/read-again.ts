/** The wait after a failed read, doubled by each failure in a row up to a minute. */
const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 60_000;

/**
 * Reads again when something asks for it, never by itself: one read at a time, and after a failure not before its wait
 * is over. A request made too early, or during a read, is kept and served once. `read` says whether it succeeded.
 */
export function createReadAgain(read: () => Promise<boolean>) {
  let run = 0;
  let reading = false;
  let kept = false;
  let failures = 0;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const now = () => {
    clearTimeout(timer);
    timer = undefined;
    kept = false;
    reading = true;
    run += 1;
    const own = run;
    void read().then((succeeded) => {
      if (own !== run) return;
      reading = false;
      failures = succeeded ? 0 : failures + 1;
      due = succeeded ? 0 : Date.now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failures - 1));
      if (kept) ask();
    });
  };
  const ask = () => {
    if (reading) kept = true;
    else if (Date.now() >= due) now();
    else timer ??= setTimeout(now, due - Date.now());
  };
  return {
    ask,
    /** Reads at once, in place of a read still running: for the user's own return to the page. */
    now,
    stop() {
      run += 1;
      clearTimeout(timer);
    },
  };
}
