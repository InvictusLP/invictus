import type { Metadata } from 'next';
import { NotFoundScreen } from '@/components/states/not-found-screen';
import { MissingPageFrame } from '@/features/shell/components/missing-page-frame';

export const metadata: Metadata = { title: 'Page not found' };

// An address that matches no page. It is shown inside the frame of the terminal, so the menu and the search are one
// step away, and it answers with the status 404.
export default function NotFound() {
  return (
    <MissingPageFrame>
      <NotFoundScreen />
    </MissingPageFrame>
  );
}
