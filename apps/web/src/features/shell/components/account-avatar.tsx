import NextImage from 'next/image';
import type { Account } from '@/providers/auth';

/** The two letters of a name, for an account with no picture. */
const initialsOf = (name: string) =>
  name
    .replace(/^@/, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || '?';

/** The picture of an account, or its initials on the raised fill; round, with a hairline. */
export function AccountAvatar({ account, size }: { account: Account; size: 'sm' | 'lg' }) {
  const box = size === 'sm' ? 'size-9 text-meta' : 'size-16 text-pair';
  return (
    <span
      aria-hidden
      className={`relative inline-flex aspect-square shrink-0 align-middle items-center justify-center overflow-hidden rounded-full bg-raised font-semibold text-white leading-none inset-ring inset-ring-line ${box}`}
    >
      {account.picture ? (
        // The picture is the vendor's, on its own host: shown as it is, not through the image service.
        <NextImage src={account.picture} alt="" fill sizes="64px" unoptimized className="rounded-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center leading-none">{initialsOf(account.name)}</span>
      )}
    </span>
  );
}
