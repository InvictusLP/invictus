import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RouteLoading } from '@/components/states/route-loading';
import { DiscoverView } from '@/features/discover';
import { firstPage } from '@/features/discover/model/first-page';

export const metadata: Metadata = { title: 'Discover' };

export default function DiscoverPage() {
  const api = (process.env.NEXT_PUBLIC_API_ORIGIN ?? '').replace(/\/$/, '');
  return (
    <>
      {process.env.NEXT_PUBLIC_MOCK_MODE === 'false' && (
        <>
          <link rel="preload" as="fetch" href={`${api}/v1/announcements`} crossOrigin="use-credentials" />
          <link rel="preload" as="fetch" href={api + firstPage} crossOrigin="use-credentials" fetchPriority="high" />
        </>
      )}
      {/* A static table and headings stand in until the browser can read filters from the URL. */}
      <Suspense fallback={<RouteLoading />}>
        <DiscoverView />
      </Suspense>
    </>
  );
}
