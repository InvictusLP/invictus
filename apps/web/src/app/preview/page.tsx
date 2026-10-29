import type { Metadata } from 'next';
import { PreviewControls } from './controls.tsx';
export const metadata: Metadata = { title: 'Preview controls' };
export default function PreviewPage() {
  return <PreviewControls />;
}
