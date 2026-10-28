'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useStoredTab } from '@/hooks';
import { cn } from '@/lib/cn';
import { isActive, NAV_ITEMS, type NavItem } from '../model/nav';

/** Where a menu item goes: its page, at the subnav tab last chosen there (owner, 2026-10-24). */
function useHref(item: NavItem) {
  const tab = useStoredTab(item.href);
  return item.tab && tab ? { pathname: item.href, query: { [item.tab]: tab } } : item.href;
}

/** The menu of the top bar. Below `lg` it is the grid of tiles that opens the menu drawer (`mobile`). */
export function NavLinks({ mobile = false, onNavigate }: { mobile?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Main"
      className={mobile ? 'grid grid-cols-2 gap-2' : 'hidden shrink-0 items-center lg:flex lg:gap-1'}
    >
      {NAV_ITEMS.map((item) => (
        <NavLink
          key={item.href}
          item={item}
          active={isActive(item, pathname)}
          mobile={mobile}
          onNavigate={onNavigate}
        />
      ))}
    </nav>
  );
}

function NavLink({
  item,
  active,
  mobile,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  mobile: boolean;
  onNavigate: (() => void) | undefined;
}) {
  const href = useHref(item);
  return (
    <Link
      prefetch={false}
      href={href}
      onClick={() => onNavigate?.()}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-9 items-center font-medium transition-colors duration-200 ease-ui',
        // Round in the bar, as its other controls; a row of the drawer keeps the corner of a list.
        mobile ? 'rounded-control' : 'rounded-full',
        // Between `md` and `lg` the links are closer and smaller, so the bar keeps room for search.
        mobile ? 'px-3.5 text-body' : 'px-2 text-meta lg:px-3.5 lg:text-body',
        // The see-through face of the first navigation, laid on the bar's black (`nav-face`, globals.css).
        active ? 'nav-face text-white' : 'text-fg-dim hover:nav-face-soft hover:text-white',
        // A tile of the drawer: its icon above its name, the whole of it to press (owner, 2026-10-24).
        mobile && 'h-auto min-h-20 flex-col items-start justify-between gap-3 p-3.5 inset-ring inset-ring-line-soft',
      )}
    >
      {mobile ? <item.icon aria-hidden className="size-5" /> : null}
      {item.label}
    </Link>
  );
}
