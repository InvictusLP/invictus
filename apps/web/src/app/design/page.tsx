import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isDevelopment } from '@/lib/env';
import { DesignKit } from './kit';

export const metadata: Metadata = { title: 'Design kit', robots: { index: false } };

// A page for reviewing the components of DESIGN.md side by side. Everything on it is sample content, so it exists in
// development only and is not part of the product.
export default function DesignPage() {
  if (!isDevelopment) notFound();
  return <DesignKit />;
}
