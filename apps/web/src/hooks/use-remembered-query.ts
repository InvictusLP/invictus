'use client';

import { type SingleParserBuilder, useQueryState } from 'nuqs';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { localText } from '@/lib/local-text';

// The choices of a view that live in the URL, so a link carries them, and are kept too, so a page reached without
// them (a link of the nav, the workstation of a pool) opens as the user left it (owner, 2026-10-24: the chain filter
// was lost on the way to a workstation). Each is kept as the URL writes it and read back by the same parser, so
// what is kept is checked as a link is.

const stored = localText('invictus:remembered');
let cachedText: string | null | undefined;
let cached: Record<string, string> = {};

const all = (): Record<string, string> => {
  const text = stored.get();
  if (text !== cachedText) {
    cachedText = text;
    try {
      const parsed: unknown = JSON.parse(text ?? '{}');
      cached = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
    } catch {
      cached = {};
    }
  }
  return cached;
};

const keep = (key: string, value: string | null) => {
  const { [key]: before, ...rest } = all();
  if ((before ?? null) === value) return;
  stored.set(JSON.stringify(value === null ? rest : { ...rest, [key]: value }));
};

/**
 * A choice in the URL under `key`, or the one last made when the URL has none, or `fallback`. Setting it writes both;
 * null clears both, back to `fallback`.
 */
export function useRememberedQuery<T extends NonNullable<unknown>>(
  key: string,
  parser: SingleParserBuilder<T>,
  fallback: T,
) {
  const [fromUrl, setUrl] = useQueryState(key, parser);
  const text = useSyncExternalStore(
    stored.subscribe,
    () => all()[key] ?? null,
    () => null,
  );
  const kept = useMemo(() => (text === null ? null : parser.parse(text)), [text, parser]);
  const set = useCallback(
    (next: T | null) => {
      keep(key, next === null ? null : parser.serialize(next));
      return setUrl(next);
    },
    [key, parser, setUrl],
  );
  return [fromUrl ?? kept ?? fallback, set] as const;
}
