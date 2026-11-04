/** Polls until the check passes; rejects after `timeoutMs`, even while a check is pending, leaving no timer behind. */
export async function until<T>(
  check: () => Promise<T | undefined | false> | T | undefined | false,
  { everyMs = 25, timeoutMs = 20_000 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  const expired = () => new Error(`until: not true within ${timeoutMs} ms`);
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(expired()), Math.max(0, deadline - Date.now()));
    });
    try {
      const found = await Promise.race([check(), timeout]);
      if (found && Date.now() < deadline) return found;
    } finally {
      clearTimeout(timer);
    }
    if (Date.now() >= deadline) throw expired();
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
