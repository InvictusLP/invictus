'use client';

import type { PoolDetail } from '@invictus/schemas';
import dynamic from 'next/dynamic';
import { type ReactNode, useState } from 'react';
import { LoadingSpinner } from '@/components/ui/loading-spinner';

const loadForm = () => import('./create-pool');
const CreatePoolDialog = dynamic(() => loadForm().then((m) => m.CreatePoolDialog), {
  loading: () => <LoadingSpinner label="Loading pool form" className="fixed inset-0" />,
});

export function CreatePool({
  detail,
  trigger,
}: {
  detail?: PoolDetail;
  trigger: (props: { onClick: () => void; onFocus: () => void; onPointerEnter: () => void }) => ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  return (
    <>
      {trigger({ onClick: () => setOpen(true), onFocus: loadForm, onPointerEnter: loadForm })}
      {open !== null ? <CreatePoolDialog detail={detail} open={open} setOpen={setOpen} /> : null}
    </>
  );
}
