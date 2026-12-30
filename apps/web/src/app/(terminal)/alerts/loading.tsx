import { ContentSkeleton } from '@/components/states/content-skeleton';
import { PageBody } from '@/features/shell/components/frame';

export default function Loading() {
  return (
    <PageBody className="items-center p-4 lg:p-6">
      <main className="flex w-full max-w-3xl flex-1 flex-col gap-6">
        <h1 className="font-semibold text-pair text-white">Alerts</h1>
        <ContentSkeleton variant="rows" label="Loading alerts" />
      </main>
    </PageBody>
  );
}
