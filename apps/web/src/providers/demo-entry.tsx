'use client';

import { useModalStatus } from '@privy-io/react-auth';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { routes } from '@/lib/routes';

/** Keep the entry inside Privy's focus trap without replacing any vendor login controls. */
export function DemoEntry() {
  const { isOpen } = useModalStatus();
  const [target, setTarget] = useState<Element | null>(null);
  useEffect(() => {
    if (!isOpen) {
      setTarget(null);
      return;
    }
    // The SDK mounts its portal after reporting the modal open. Only watch until its content exists.
    const observer = new MutationObserver(find);
    function find() {
      const content = document.querySelector('#privy-modal-content #privy-content-footer-container');
      if (!content) return;
      setTarget(content);
      observer.disconnect();
    }
    observer.observe(document.body, { childList: true, subtree: true });
    find();
    return () => observer.disconnect();
  }, [isOpen]);

  if (!isOpen || !target) return null;
  return createPortal(
    <div className="flex flex-col gap-2 border-line border-t px-5 py-4 text-center">
      <Button asChild variant="quiet" size="full">
        <Link prefetch={false} href={routes.demo}>
          Try demo
        </Link>
      </Button>
    </div>,
    target,
  );
}
