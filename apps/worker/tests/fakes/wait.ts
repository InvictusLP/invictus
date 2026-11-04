/** Polls until the check passes; rejects after `timeoutMs` so a check that never holds leaves no timer behind. */
export async function until<T>(
  check: () => Promise<T | undefined | false> | T | undefined | false,
  { everyMs = 25, timeoutMs = 20_000 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() >= deadline) throw new Error(`until: not true within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
