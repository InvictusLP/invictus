import type { Metadata } from 'next';
import { NotBuilt } from '@/components/states/not-built';

export const metadata: Metadata = { title: 'Wallet' };

export default function WalletPage() {
  return <NotBuilt screen="Wallet" />;
}
