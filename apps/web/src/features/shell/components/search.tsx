'use client';

import { Search as SearchIcon } from 'lucide-react';
import type { Route } from 'next';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Kbd } from '@/components/ui/kbd';

const preloadSearch = () => import('./search-palette');
const SearchPalette = dynamic(() => import('./search-palette'), { ssr: false });

/** True when the key was typed into a field, where `/` is a character and not a shortcut. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** The search field of the top bar. It opens the command palette; `/` and Ctrl or Cmd with K open it too. */
export function Search() {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  if (open && !everOpened) setEverOpened(true);
  const router = useRouter();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const palette = event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey);
      if (!palette && !(event.key === '/' && !isTyping(event.target))) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const go = (href: Route) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Search"
        onFocus={preloadSearch}
        onPointerEnter={preloadSearch}
        className="flex h-9 w-full items-center gap-1.5 rounded-full bg-surface px-2 text-fg-muted inset-ring inset-ring-line transition-colors duration-200 ease-ui hover:inset-ring-line-hover xl:gap-2.5 xl:px-3"
      >
        <SearchIcon aria-hidden className="size-4 shrink-0 text-fg-soft" />
        <span className="search-short flex h-4 flex-1 items-center text-left text-meta leading-none">Search</span>
        <span className="search-long hidden h-4 min-w-0 flex-1 items-center text-left text-meta leading-none">
          Search pools, tokens…
        </span>
        <span className="search-shortcut hidden max-lg:hidden!">
          <Kbd>/</Kbd>
        </span>
      </button>

      {/* Mounted from the first time it is opened, so its code is not part of the first load. */}
      {everOpened ? <SearchPalette open={open} onOpenChange={setOpen} onGo={go} /> : null}
    </>
  );
}
