'use client';

import { useEffect, useState } from 'react';

/** A value that follows `value` once it has stopped changing for `pause` milliseconds. */
export function useSettled<T>(value: T, pause: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), pause);
    return () => window.clearTimeout(timer);
  }, [value, pause]);
  return settled;
}
