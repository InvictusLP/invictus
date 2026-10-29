'use client';

import Image from 'next/image';
import { Dialog as Primitive } from 'radix-ui';
import { useEffect, useState } from 'react';
import { Wordmark } from '@/components/identity/wordmark';
import { Button } from '@/components/ui/button';
import { DotField } from '@/components/ui/dot-field';
import { useMediaQuery } from '@/hooks';
import type { AnnouncementUpdate } from '@/internal/schemas/public';
import { cn } from '@/lib/cn';
import { useAnnouncements } from '../hooks/use-announcements';
import { markVersionSeen, onOpenUpdates, useSeen } from '../model/seen';

/**
 * "What's new": the slides of a release, laid out as BasedBot's (owner, 2026-10-24): the recording of the feature
 * across the top, its name and what it does centred under it, the dots of the slides, and Next at the corner. No
 * header: Escape or a press beside the panel closes it. It opens by itself once per version, when the browser is idle
 * so it never holds up the first paint, and again whenever the menu asks. Closing it marks the version as seen.
 */
export function UpdatesDialog() {
  const announcements = useAnnouncements();
  const seen = useSeen();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  // Which way the slides move: a slide further on comes in from the right, an earlier one from the left.
  const [forward, setForward] = useState(true);
  const go = (index: number) => {
    setForward(index >= at);
    setAt(index);
  };
  const updates = announcements.data?.updates ?? [];
  const version = announcements.data?.version ?? null;
  const count = updates.length;

  // Not on every answer: the list is read again each minute, and a slide being read must not jump back to the first.
  useEffect(() => {
    if (!seen || !version || count === 0 || seen.version === version) return;
    const show = () => {
      setAt(0);
      setOpen(true);
    };
    if ('requestIdleCallback' in window) {
      const handle = window.requestIdleCallback(show, { timeout: 3000 });
      return () => window.cancelIdleCallback(handle);
    }
    // Safari has no idle callback.
    const handle = setTimeout(show, 1500);
    return () => clearTimeout(handle);
  }, [seen, version, count]);

  useEffect(
    () =>
      onOpenUpdates(() => {
        setAt(0);
        setOpen(true);
      }),
    [],
  );

  // The next recording is fetched while this slide is watched, so Next shows it at once: its poster, and a video's
  // start, which a video element asks for as soon as it has an address.
  const next = updates[at + 1]?.media;
  useEffect(() => {
    if (!next) return;
    if (next.kind === 'image') {
      new window.Image().src = next.url;
      return;
    }
    new window.Image().src = next.poster;
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.src = next.url;
    return () => {
      video.removeAttribute('src');
      video.load();
    };
  }, [next]);

  const change = (value: boolean) => {
    setOpen(value);
    if (!value && version) markVersionSeen(version);
  };
  const update = updates[Math.min(at, count - 1)];
  const last = at >= count - 1;
  return (
    <Primitive.Root open={open} onOpenChange={change}>
      <Primitive.Portal>
        <Primitive.Overlay className="data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-canvas/70 backdrop-blur-xs data-[state=closed]:animate-out data-[state=open]:animate-in" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <Primitive.Content
            tabIndex={-1}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus();
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' && !last) go(at + 1);
              if (event.key === 'ArrowLeft' && at > 0) go(at - 1);
            }}
            className={cn(
              'pointer-events-auto relative flex max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-card bg-panel text-body text-fg inset-ring inset-ring-edge outline-none duration-300 ease-ui',
              'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=open]:animate-in',
            )}
          >
            <Primitive.Title className="sr-only">What's new</Primitive.Title>
            <Primitive.Description className="sr-only">
              What changed in this release of the terminal
            </Primitive.Description>
            {update ? (
              <Slide key={update.id} update={update} forward={forward} />
            ) : (
              <p className="p-8 text-center text-fg-soft">Nothing new right now. Updates of the terminal show here.</p>
            )}
            <div className="flex shrink-0 flex-col items-center gap-4 px-6 pb-6">
              {count > 1 ? (
                <div className="flex items-center gap-2">
                  {updates.map((item, index) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={`Slide ${index + 1} of ${count}`}
                      aria-current={index === at}
                      onClick={() => go(index)}
                      className={cn(
                        'size-2 rounded-full transition duration-200 ease-ui',
                        index === at ? 'scale-125 bg-white' : 'bg-fill-5 hover:bg-fg-dim',
                      )}
                    />
                  ))}
                </div>
              ) : null}
              <div className="flex w-full items-center justify-between gap-2">
                {at > 0 ? (
                  <Button variant="ghost" size="lg" onClick={() => go(at - 1)}>
                    Back
                  </Button>
                ) : (
                  <span />
                )}
                <Button
                  variant="commit"
                  size="lg"
                  className="min-w-24"
                  onClick={() => (last || !update ? change(false) : go(at + 1))}
                >
                  {last || !update ? 'Done' : 'Next'}
                </Button>
              </div>
            </div>
          </Primitive.Content>
        </div>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

function Slide({ update, forward }: { update: AnnouncementUpdate; forward: boolean }) {
  const external = update.link?.url.startsWith('https://') ?? false;
  // A user who asked for less motion sees a video's first frame, still.
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  const media = update.media;
  const picture =
    media && (media.kind === 'image' || still) ? (media.kind === 'image' ? media.url : media.poster) : null;
  return (
    // Keyed by the slide, so each one comes in with the same short fade.
    <div
      className={cn(
        'flex min-h-0 animate-in flex-col overflow-y-auto fade-in-0 duration-300 ease-ui motion-reduce:animate-none',
        forward ? 'slide-in-from-right-6' : 'slide-in-from-left-6',
      )}
    >
      <div className="relative aspect-video w-full shrink-0 overflow-hidden border-line border-b bg-well">
        {media && picture ? (
          <Image
            src={picture}
            alt={media.alt}
            fill
            sizes="56rem"
            className="animate-in object-cover fade-in-0 duration-500 ease-ui motion-reduce:animate-none"
          />
        ) : media?.kind === 'video' ? (
          // Muted, looped and inline, so it plays by itself on every browser, as a GIF would; its poster holds the
          // place until it plays.
          <video
            key={media.url}
            src={media.url}
            poster={media.poster}
            aria-label={media.alt}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            className="absolute inset-0 size-full animate-in object-cover fade-in-0 duration-500 ease-ui"
          />
        ) : (
          <div className="flex size-full items-center justify-center">
            <DotField pattern="dot-grid" className="inset-0" />
            <Wordmark />
          </div>
        )}
      </div>
      <div className="mx-auto flex min-h-40 max-w-xl flex-col items-center gap-3 px-6 pt-6 pb-5 text-center">
        <h3 className="font-semibold text-title text-white">{update.title}</h3>
        <p className="text-fg-soft">{update.body}</p>
        {update.link ? (
          <a
            href={update.link.url}
            {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
            className="font-medium text-white underline underline-offset-2 hover:no-underline"
          >
            {update.link.label}
          </a>
        ) : null}
      </div>
    </div>
  );
}
