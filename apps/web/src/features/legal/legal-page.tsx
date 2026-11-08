import Link from 'next/link';
import { routes } from '@/lib/routes';

export type LegalContent = { title: string; status: string; body?: string[]; url?: string };

/**
 * One legal text as a static page. The text lives in `src/content/legal/<name>.json`: `final` shows its body, `hosted`
 * points to where the site publishes it, and any other status says only that the text is pending legal review. A
 * production build refuses to ship a pending page (`scripts/legal-pages.mjs`).
 */
export function LegalPage({ page }: { page: LegalContent }) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-5 py-16">
      <h1 className="font-semibold text-2xl">{page.title}</h1>
      {page.status === 'hosted' && page.url ? (
        <p className="text-fg-soft">
          This text is published at{' '}
          <a href={page.url} rel="noopener noreferrer" className="underline underline-offset-2">
            {page.url}
          </a>
          .
        </p>
      ) : page.status === 'final' ? (
        (page.body ?? []).map((paragraph) => (
          <p key={paragraph} className="text-fg-soft">
            {paragraph}
          </p>
        ))
      ) : (
        <p className="text-fg-soft">This text is pending legal review.</p>
      )}
      <Link prefetch={false} href={routes.discover} className="underline underline-offset-2">
        Back to Discover
      </Link>
    </main>
  );
}
