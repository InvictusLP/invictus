import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../settings.ts';
import { createSlowGuard } from './slow.ts';

const { hardBytes, softBytes, softMs } = defaultSettings['api.live'].slow;
const guard = () => createSlowGuard(() => defaultSettings['api.live'].slow);

describe('slow socket guard', () => {
  it('lets a drained buffer pass however long it has been quiet', () => {
    const slow = guard();
    expect(slow(0, 0)).toBe(false);
    expect(slow(softBytes, softMs * 10)).toBe(false);
  });

  it('closes at once past the hard bound', () => {
    expect(guard()(hardBytes + 1, 0)).toBe(true);
    expect(guard()(hardBytes, 0)).toBe(false);
  });

  it('closes past the soft bound only after it held without a break', () => {
    const slow = guard();
    expect(slow(softBytes + 1, 0)).toBe(false);
    expect(slow(softBytes + 1, softMs - 1)).toBe(false);
    expect(slow(softBytes + 1, softMs)).toBe(true);
  });

  it('forgets the soft overrun when the buffer drains', () => {
    const slow = guard();
    slow(softBytes + 1, 0);
    expect(slow(softBytes, softMs - 1)).toBe(false);
    expect(slow(softBytes + 1, softMs)).toBe(false);
    expect(slow(softBytes + 1, softMs * 2 - 1)).toBe(false);
    expect(slow(softBytes + 1, softMs * 2)).toBe(true);
  });
});
