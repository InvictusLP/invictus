'use client';

import type { PoolDetail } from '@invictus/schemas';
import dynamic from 'next/dynamic';
import { type MouseEvent, type ReactNode, useRef, useState } from 'react';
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
  trigger: (props: {
    onClick: (event: MouseEvent<HTMLElement>) => void;
    onFocus: () => void;
    onPointerEnter: () => void;
  }) => ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const opener = useRef<HTMLElement>(null);
  const start = (event: MouseEvent<HTMLElement>) => {
    opener.current = event.currentTarget;
    setOpen(true);
  };
  return (
    <>
      {trigger({ onClick: start, onFocus: loadForm, onPointerEnter: loadForm })}
      {open !== null ? <CreatePoolDialog detail={detail} open={open} setOpen={setOpen} opener={opener} /> : null}
    </>
  );
}
