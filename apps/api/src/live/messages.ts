import { type LiveClientMessage, liveClientMessageSchema } from '@invictus/contracts';

/** How many frames fit in the current one-second window; a fixed window is O(1) and bounds a flood. */
export function createFrameLimiter(maxPerSecond: () => number): (now: number) => boolean {
  let windowStart = 0;
  let count = 0;
  return (now) => {
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    return count <= maxPerSecond();
  };
}

/** A client frame's text as a message, or null when it is not JSON or not a message of the contract. */
export function parseFrame(text: string): LiveClientMessage | null {
  try {
    const parsed = liveClientMessageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
