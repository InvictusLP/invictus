import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDebounce } from './use-debounce';

// A minimal renderer: the hook is `useState` and one `useEffect`, so a fake of both drives it with fake timers.
const fake = vi.hoisted(() => ({
  state: undefined as { value: unknown } | undefined,
  deps: undefined as readonly unknown[] | undefined,
  cleanup: undefined as (() => void) | undefined,
  rerender: () => {},
}));

vi.mock('react', () => ({
  useState: (initial: unknown): [unknown, (next: unknown) => void] => {
    fake.state ??= { value: initial };
    const box = fake.state;
    return [
      box.value,
      (next) => {
        box.value = next;
        fake.rerender();
      },
    ];
  },
  useEffect: (effect: () => (() => void) | undefined, deps: readonly unknown[]) => {
    if (fake.deps?.length === deps.length && deps.every((dep, i) => Object.is(dep, fake.deps?.[i]))) return;
    fake.cleanup?.();
    fake.deps = deps;
    fake.cleanup = effect();
  },
}));

describe('useDebounce', () => {
  let current = 0;
  const render = (value: number, delay = 100) => {
    fake.rerender = () => {
      current = useDebounce(value, delay);
    };
    fake.rerender();
    return current;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    fake.state = undefined;
    fake.deps = undefined;
    fake.cleanup = undefined;
  });
  afterEach(() => vi.useRealTimers());

  it('answers the first value at once and a changed one only after the pause', () => {
    expect(render(1)).toBe(1);
    expect(render(2)).toBe(1);
    vi.advanceTimersByTime(99);
    expect(current).toBe(1);
    vi.advanceTimersByTime(1);
    expect(current).toBe(2);
  });

  it('restarts the pause on every change and settles on the last value', () => {
    render(1);
    render(2);
    vi.advanceTimersByTime(80);
    render(3);
    vi.advanceTimersByTime(80);
    expect(current).toBe(1);
    vi.advanceTimersByTime(20);
    expect(current).toBe(3);
  });
});
