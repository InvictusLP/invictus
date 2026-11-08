import type { ReactNode } from 'react';

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-6 py-12 text-fg [&_h1]:text-3xl [&_h2]:text-xl [&_p]:leading-relaxed">
      {children}
    </main>
  );
}
