'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PanelLabel } from '@/components/ui/panel';
import { notices } from '@/components/ui/toast';
import { HandleStatus } from '@/features/handles/components/handle-status';
import { claimProblem, cooldownText, useClaimHandle, useHandleCheck } from '@/features/handles/hooks/use-handles';

type EditCodeProps = { code: string; changeableAt: number | null };

/**
 * Edit the referral code, which is also the handle on this page: 3 to 24 letters and digits, unique whatever the case
 * and first come, first served (`packages/schemas/src/private/handles.ts`). While the user types, the box says whether
 * the code is free; the claim's own answer is what counts, so a code taken in the meantime is refused there and said
 * so in the dialog, which stays open. A code can be changed again 30 days after it was last set.
 */
export function EditCode({ code, changeableAt }: EditCodeProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(code);
  const value = typed.trim();
  const state = useHandleCheck('code', value);
  const claim = useClaimHandle('code');
  const waiting = changeableAt !== null;
  const refused = claim.isError ? claimProblem(claim.error) : null;
  const ready = !waiting && value !== code && (state === 'available' || state === 'yours') && !claim.isPending;
  return (
    <>
      <Button
        variant="ghost"
        size="md"
        onClick={() => {
          setTyped(code);
          claim.reset();
          setOpen(true);
        }}
      >
        Edit referral
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Edit code"
          description="Choose the code of your referral link"
          className="h-auto max-w-md"
        >
          <form
            className="flex flex-col gap-5 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready) return;
              claim.mutate(value, {
                onSuccess: () => {
                  notices.accountUpdated('Referral code saved');
                  setOpen(false);
                },
              });
            }}
          >
            <div className="flex flex-col gap-2">
              <PanelLabel>Code</PanelLabel>
              <Input
                aria-label="Code"
                aria-invalid={state === 'invalid' || state === 'taken' || state === 'reserved' ? true : undefined}
                autoComplete="off"
                spellCheck={false}
                maxLength={24}
                disabled={waiting}
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  claim.reset();
                }}
              />
              {waiting ? (
                <p className="text-fg-soft text-meta">{cooldownText(changeableAt)}</p>
              ) : (
                <HandleStatus
                  kind="code"
                  value={value}
                  state={value === code ? null : state}
                  refused={refused}
                  hint="Your link and your handle on this page change with it"
                />
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="quiet" size="lg" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="lg" disabled={!ready}>
                {claim.isPending ? 'Saving…' : 'Save code'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
