'use client';

import type { ReactNode } from 'react';
import { AppFrame } from './frame';
import { useInsideFrame } from './frame-context.tsx';

/** Root route errors can replace the terminal layout; nested errors already inherit its shell. */
export function EnsureAppFrame({ children }: { children: ReactNode }) {
  return useInsideFrame() ? children : <AppFrame>{children}</AppFrame>;
}
