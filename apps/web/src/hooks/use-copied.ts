'use client';

import { useEffect, useRef, useState } from 'react';

/** How long a copy control shows its check, in milliseconds. */
const SHOWN_MS = 1600;

/**
 * Runs a copy and says, for a moment, that it went through, so the control that was pressed can turn into a green
 * check where the user is looking (owner, 2026-10-14: every action gives feedback in place, besides its toast).
 * `copy` is the copy itself and resolves true when it worked; a refused copy shows no check.
 */
export const useCopied = (copy: () => Promise<boolean>) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const run = async () => {
    if (!(await copy())) return;
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), SHOWN_MS);
  };
  return { copied, run };
};
