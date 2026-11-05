import type { ApiSettings } from '../settings.ts';

/**
 * Whether a socket's send buffer says its peer cannot keep up: past `hardBytes` at once, or past `softBytes` without a
 * break for `softMs`. One guard per socket; call it with the buffered bytes after each send. O(1) time and memory.
 */
export function createSlowGuard(
  settings: () => ApiSettings['api.live']['slow'],
): (buffered: number, now: number) => boolean {
  let since: number | undefined;
  return (buffered, now) => {
    const { hardBytes, softBytes, softMs } = settings();
    if (buffered > hardBytes) return true;
    if (buffered <= softBytes) {
      since = undefined;
      return false;
    }
    since ??= now;
    return now - since >= softMs;
  };
}
