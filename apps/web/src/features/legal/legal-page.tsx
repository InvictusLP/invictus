import Link from 'next/link';
import { routes } from '@/lib/routes';

export type LegalContent = { title: string; status: string; body: string[] };

/**
 * One legal text as a static page. The text lives in `src/content/legal/<name>.json`; a page whose status is not
 * `final` says only that its text is pending legal review, and a production build refuses to ship it
 * (`scripts/legal-pages.mjs`).
 */
export function LegalPage({ page }: { page: LegalContent }) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-5 py-16">
      <h1 className="font-semibold text-2xl">{page.title}</h1>
      {page.status === 'final' ? (
        page.body.map((paragraph) => (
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
