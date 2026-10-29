'use client';

import {
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  LoaderCircle,
  Music,
  Play,
  Share2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import NextImage from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAINS } from '@/components/identity/registry';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { notices } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';
import { inbox } from '@/features/alerts';
import { useRewards } from '@/features/rewards';
import { useCopied } from '@/hooks';
import { cn } from '@/lib/cn';
import {
  backgroundOf,
  CANDLE_REPLAY_MS,
  CARD_HEIGHT,
  CARD_WIDTH,
  type CardContent,
  type CardPaint,
  drawCard,
  fileNameOf,
  linkOf,
  THEMES,
  type Theme,
} from '../model/card';
import { checkFile, fitsCard, LIMITS, MediaError, within } from '../model/media';

const LOGO = '/images/logo.webp';
/** The name over a group of choices: plain words in the quiet colour, no capitals (owner, 2026-10-15). */
const LABEL = 'text-fg-dim text-meta';
const BLUR_OPTIONS = [
  { value: 'blur', label: 'Blur' },
  { value: 'sharp', label: 'Sharp' },
] as const;
/** The longest video a card is recorded for (owner, 2026-10-15: thirty seconds; a longer video is cut there). */
const VIDEO_SECONDS = 30;
/** The kinds of file a card is recorded as, best first: MP4 with its sound (owner, 2026-10-15), else WebM. */
const RECORDINGS = [
  // AAC sound plays everywhere; a browser without an AAC encoder (Chromium) puts Opus sound in the MP4 instead.
  { type: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
  { type: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' },
  { type: 'video/mp4;codecs=avc1.42E01E,opus', extension: 'mp4' },
  { type: 'video/mp4', extension: 'mp4' },
  { type: 'video/webm;codecs=vp9,opus', extension: 'webm' },
  { type: 'video/webm', extension: 'webm' },
] as const;
/** The files a background and a sound may be, for the picker; what a file really is, is read from its bytes. */
const BACKGROUND_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime';
const SOUND_TYPES =
  'audio/mpeg,audio/wav,audio/ogg,audio/flac,audio/mp4,audio/x-m4a,audio/webm,.mp3,.wav,.ogg,.m4a,.flac';

/**
 * The sound of the studio: one audio graph that every sound goes through (owner, 2026-10-24: a video's sound was not
 * heard in the preview). Each sound goes both to the speakers, through a gain the preview can turn down, and to a
 * track a recording carries, which is never turned down. A video element gives its sound to one graph only, once.
 */
type Mixer = { context: AudioContext; speakers: GainNode; out: MediaStreamAudioDestinationNode };
const createMixer = (): Mixer => {
  const context = new AudioContext();
  const speakers = context.createGain();
  speakers.connect(context.destination);
  return { context, speakers, out: context.createMediaStreamDestination() };
};
const routed = new WeakSet<HTMLVideoElement>();
const route = (mixer: Mixer, video: HTMLVideoElement) => {
  if (routed.has(video)) return;
  const source = mixer.context.createMediaElementSource(video);
  source.connect(mixer.speakers);
  source.connect(mixer.out);
  routed.add(video);
};
/** A sound the user put under the card, decoded. */
type Sound = { name: string; buffer: AudioBuffer };
/** Plays a sound from its start, to the speakers and the recording; the returned stop fades it out first. */
const playSound = (mixer: Mixer, sound: Sound) => {
  const source = mixer.context.createBufferSource();
  const gain = mixer.context.createGain();
  source.buffer = sound.buffer;
  source.connect(gain);
  gain.connect(mixer.speakers);
  gain.connect(mixer.out);
  source.start();
  return () => {
    const now = mixer.context.currentTime;
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.4);
    source.stop(now + 0.45);
  };
};
/** How long a replay of the chart runs, and how long its last frame is held in a video. */
const REPLAY_MS = 5600;
const HOLD_MS = 900;
/** How long the last frame is held, and how long the recorder is given to hand over its last part, at the end. */
const TAIL_MS = 1500;
const FLUSH_MS = 400;

// A picture is read once and kept: changing the theme back and forth draws at once.
const pictures = new Map<string, Promise<HTMLImageElement>>();
const pictureOf = (source: string) => {
  const known = pictures.get(source);
  if (known) return known;
  const loading = new Promise<HTMLImageElement>((done, failed) => {
    const picture = new window.Image();
    picture.onload = () => done(picture);
    picture.onerror = () => failed(new Error('The picture could not be read.'));
    picture.src = source;
  });
  pictures.set(source, loading);
  return loading;
};

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The logo with every drawn part of it white: on a picture, the mark is not in the brand red. */
const whiteLogo = async () => {
  const logo = await pictureOf(LOGO);
  const surface = document.createElement('canvas');
  surface.width = logo.naturalWidth;
  surface.height = logo.naturalHeight;
  const ctx = surface.getContext('2d');
  if (!ctx) return logo;
  ctx.drawImage(logo, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = token('--color-card-ink');
  ctx.fillRect(0, 0, surface.width, surface.height);
  return surface;
};

/** What a user put behind the card: a picture or a video of their own. */
type Media = { kind: 'image' | 'video'; url: string; source: HTMLImageElement | HTMLVideoElement };

/**
 * Reads a file the user chose for the background. What it is, is read from its bytes and it is opened as that type
 * only; a picture or a frame too large to draw is refused, and so is a file that does not open within a while.
 */
const readMedia = async (file: File): Promise<Media> => {
  const { kind, type } = await checkFile(file, 'background');
  const url = URL.createObjectURL(new Blob([file], { type }));
  try {
    if (kind === 'image') {
      const picture = new window.Image();
      picture.decoding = 'async';
      picture.src = url;
      await within(picture.decode(), 15_000, 'The picture took too long to open');
      if (!fitsCard(picture.naturalWidth, picture.naturalHeight))
        throw new MediaError(`The picture is larger than ${LIMITS.side} pixels a side`);
      return { kind: 'image', url, source: picture };
    }
    const video = document.createElement('video');
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    await within(
      new Promise<void>((done, failed) => {
        video.onloadeddata = () => done();
        video.onerror = () => failed(new MediaError('The video could not be read'));
      }),
      20_000,
      'The video took too long to open',
    );
    if (!fitsCard(video.videoWidth, video.videoHeight) || !(video.duration > 0))
      throw new MediaError(`The video is larger than ${LIMITS.side} pixels a side, or has no length`);
    // The card reads the size of a picture from these two.
    video.width = video.videoWidth;
    video.height = video.videoHeight;
    return { kind: 'video', url, source: video };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
};

/** Reads a sound the user chose to put under the card's video, by its bytes, and decodes it. */
const readSound = async (file: File, mixer: Mixer): Promise<Sound> => {
  await checkFile(file, 'sound');
  const buffer = await within(
    mixer.context.decodeAudioData(await file.arrayBuffer()),
    20_000,
    'The sound took too long to open',
  ).catch((error: unknown) => {
    throw error instanceof MediaError ? error : new MediaError('The sound could not be read');
  });
  if (buffer.duration > LIMITS.soundSeconds) throw new MediaError('The sound is longer than ten minutes');
  return { name: file.name.slice(0, 64), buffer };
};

/**
 * The avatars of a pair's tokens, for the coins of a replay: a logo read without credentials, so the canvas stays
 * clean, or the first letter of the symbol where there is none or it does not load.
 */
const logos = new Map<string, Promise<HTMLImageElement | null>>();
const logoOf = (source: string) => {
  const known = logos.get(source);
  if (known) return known;
  const loading = new Promise<HTMLImageElement | null>((done) => {
    const picture = new window.Image();
    picture.crossOrigin = 'anonymous';
    picture.onload = () => done(picture);
    picture.onerror = () => done(null);
    picture.src = source;
  });
  logos.set(source, loading);
  return loading;
};
const coinPictures = (tokens: NonNullable<CardContent['coins']>) =>
  Promise.all(
    tokens.map(async (token) => ({
      letter: token.symbol.slice(0, 1).toUpperCase(),
      picture: token.logo ? await logoOf(token.logo) : null,
    })),
  );

const saveAs = (blob: Blob, name: string) => {
  const address = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  // Given back a little later: a browser may still be reading the file when the click returns.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
};

/** The chains' logos for the foot of a card, read once; a logo that fails is left out, never drawn broken. */
let chainLogos: Promise<HTMLImageElement[]> | null = null;
const chainPictures = () => {
  chainLogos ??= Promise.all(CHAINS.map((chain) => pictureOf(chain.logo).catch(() => null))).then((all) =>
    all.filter((picture): picture is HTMLImageElement => picture !== null),
  );
  return chainLogos;
};

/**
 * The figure chip of the referral, named without the code itself (owner, 2026-10-15): on, the card points to the user's
 * referral link; off, to the site.
 */
const REFERRAL = 'Referral code';

function CardStudio({ content, onRecording }: { content: CardContent; onRecording: (recording: boolean) => void }) {
  // The user's referral code, read only while a card is open; without one (signed out, or a failure) the card points
  // to the site and the chip is not offered.
  const rewards = useRewards();
  const referral = rewards.data?.referral.code ?? null;
  const canvas = useRef<HTMLCanvasElement>(null);
  const number = useRef<HTMLSpanElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const soundPicker = useRef<HTMLInputElement>(null);
  const mixer = useRef<Mixer | null>(null);
  const paint = useRef<CardPaint | null>(null);
  const progress = useRef(1);
  const [theme, setTheme] = useState<Theme | 'custom'>('whale');
  const [media, setMedia] = useState<Media | null>(null);
  const [sound, setSound] = useState<Sound | null>(null);
  // Whether the preview is heard; a recording always carries the sound.
  const [hear, setHear] = useState(true);
  const [blur, setBlur] = useState<'blur' | 'sharp'>('blur');
  const [hidden, setHidden] = useState<string[]>([]);
  const [chart, setChart] = useState(true);
  const [state, setState] = useState<'drawing' | 'ready' | 'failed'>('drawing');
  const [busy, setBusy] = useState<'replay' | 'video' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A file can be handed to another app only where the browser can do so, which is known after the page is there.
  const [canShare, setCanShare] = useState(false);
  useEffect(() => setCanShare(typeof navigator.share === 'function' && typeof navigator.canShare === 'function'), []);

  const custom = theme === 'custom' && media !== null;
  const moving = custom && media.kind === 'video';
  const hasChart = content.chart !== undefined || content.calendar !== undefined;

  // What is drawn is read when a frame is drawn, so a frame of a video or of a replay always has the last choices.
  const link = linkOf(referral && !hidden.includes(REFERRAL) ? referral : null);
  const options = useRef({ content, hidden, chart, softened: false, link });
  const draw = useCallback(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !paint.current) return;
    const now = options.current;
    drawCard(ctx, now.content, paint.current, {
      hidden: now.hidden,
      chart: now.chart,
      progress: progress.current,
      blur: now.softened ? 22 : 0,
      link: now.link,
    });
  }, []);

  // The picture and the logo are read when the background changes; the card is then drawn on them.
  useEffect(() => {
    let current = true;
    setState('drawing');
    const background = custom
      ? Promise.resolve(media.source)
      : pictureOf(backgroundOf(theme === 'custom' ? 'whale' : theme, content.loss, blur === 'blur'));
    Promise.all([background, whiteLogo(), chainPictures(), coinPictures(content.coins ?? []), document.fonts.ready])
      .then(([picture, logo, chains, coins]) => {
        const surface = canvas.current;
        if (!current || !surface) return;
        paint.current = {
          background: picture,
          logo,
          // The families the page itself resolved, so the card is set in the type of the terminal.
          sans: getComputedStyle(surface).fontFamily,
          mono: number.current ? getComputedStyle(number.current).fontFamily : 'monospace',
          white: token('--color-card-ink'),
          dark: token('--color-card-shade'),
          gain: token('--color-bull'),
          lossColor: token('--color-bear'),
          chains,
          coins,
          raised: token('--color-raised'),
          soft: token('--color-fg-soft'),
        };
        draw();
        setState('ready');
      })
      .catch(() => current && setState('failed'));
    return () => {
      current = false;
    };
  }, [theme, media, custom, blur, content.loss, content.coins, draw]);

  // A choice that changes what the card says draws it again on the picture it has.
  const softened = custom && blur === 'blur';
  useEffect(() => {
    options.current = { content, hidden, chart, softened, link };
    draw();
  }, [draw, content, hidden, chart, softened, link]);

  // A video behind the card moves, so the card is drawn again with every frame while it is there.
  useEffect(() => {
    if (!moving) return;
    let frame = requestAnimationFrame(function next() {
      draw();
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [moving, draw]);

  // The address of an uploaded file is given back when it is replaced or the dialog closes.
  useEffect(
    () => () => {
      if (!media) return;
      if (media.source instanceof HTMLVideoElement) {
        media.source.pause();
        media.source.removeAttribute('src');
        media.source.load();
      }
      URL.revokeObjectURL(media.url);
    },
    [media],
  );
  // The preview is heard or not; what the recording carries does not change.
  useEffect(() => {
    if (mixer.current) mixer.current.speakers.gain.value = hear ? 1 : 0;
  }, [hear]);
  // The sound of the studio stops with the dialog.
  useEffect(
    () => () => {
      void mixer.current?.context.close();
      mixer.current = null;
    },
    [],
  );
  /**
   * The audio graph, made on the first press that needs it, so the browser lets it play, and woken if it was asleep.
   */
  const mix = useCallback(() => {
    mixer.current ??= createMixer();
    mixer.current.speakers.gain.value = hear ? 1 : 0;
    if (mixer.current.context.state !== 'running') void mixer.current.context.resume().catch(() => {});
    return mixer.current;
  }, [hear]);

  const candles = content.chart?.kind === 'candles';
  const replayMs = candles ? CANDLE_REPLAY_MS : REPLAY_MS;
  /** Draws frames for a while. With `replay` the chart grows from its first point to its last over that time. */
  const run = useCallback(
    (milliseconds: number, replay: boolean) =>
      new Promise<void>((done) => {
        const start = performance.now();
        const next = (now: number) => {
          const part = Math.min((now - start) / milliseconds, 1);
          // A line is eased both ways; candles keep their own pace (quick market, slow position) and are not eased.
          progress.current = !replay ? 1 : candles ? part : (1 - Math.cos(Math.PI * part)) / 2;
          draw();
          if (part < 1) requestAnimationFrame(next);
          else done();
        };
        requestAnimationFrame(next);
      }),
    [draw, candles],
  );

  /** The sound under the card, from its start, while a replay or a recording runs; nothing when there is none. */
  const startSound = () => (sound ? playSound(mix(), sound) : () => {});

  const replay = async () => {
    setBusy('replay');
    const stop = startSound();
    await run(replayMs, true);
    stop();
    setBusy(null);
  };

  const blob = useCallback(
    () =>
      new Promise<Blob>((done, failed) =>
        canvas.current?.toBlob((made) => (made ? done(made) : failed(new Error('no image'))), 'image/png'),
      ),
    [],
  );
  const copied = useCopied(async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await blob() })]);
      notices.copied('Image');
      return true;
    } catch {
      notices.copyFailed();
      return false;
    }
  });
  // Saving gives the same check in place: the browser's download is easy to miss.
  const saved = useCopied(async () => {
    saveAs(await blob(), fileNameOf(content.name));
    return true;
  });
  const share = async () => {
    const file = new File([await blob()], fileNameOf(content.name), { type: 'image/png' });
    // A share the user closed is not a failure, and one the browser cannot make falls back to the file.
    if (navigator.canShare({ files: [file] }))
      await navigator.share({ files: [file], title: content.name }).catch(() => {});
    else saveAs(file, file.name);
  };

  /**
   * Records the card as it moves: the replay of its chart, the video behind it, or both, with the sound of the video
   * and the sound the user put under it. A video behind the card is recorded to its end or for thirty seconds,
   * whichever comes first. The file is an MP4 where the browser can make one, and a WebM where it cannot, which the
   * status line says. It is saved only once the recorder has stopped and handed over all of it, after the last frame
   * has been held, so it is never cut short (owner, 2026-10-24); it is then saved by itself, and its toast and its
   * row in the notifications save it again. The dialog cannot be closed while it records, and a recording the tab
   * was hidden during is given up, as its frames stopped while its clock ran.
   */
  const record = async () => {
    const surface = canvas.current;
    const kind = RECORDINGS.find((item) => MediaRecorder.isTypeSupported(item.type));
    if (!surface || !kind) {
      setProblem('This browser cannot record a video');
      return;
    }
    const toast = `video-${Date.now()}`;
    notices.fileMaking(`Making the video of ${content.name}`, toast);
    setBusy('video');
    onRecording(true);
    setProblem(null);
    let hidden = false;
    const watch = () => {
      if (document.hidden) hidden = true;
    };
    document.addEventListener('visibilitychange', watch);
    let stopSound = () => {};
    try {
      const video = moving && media.source instanceof HTMLVideoElement ? media.source : null;
      const stream = surface.captureStream(30);
      if (video || sound) {
        const graph = mix();
        await graph.context.resume();
        for (const track of graph.out.stream.getAudioTracks()) stream.addTrack(track);
      }
      const recorder = new MediaRecorder(stream, {
        mimeType: kind.type,
        videoBitsPerSecond: 8_000_000,
        audioBitsPerSecond: 160_000,
      });
      const parts: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) parts.push(event.data);
      };
      // The last part is handed over before the recorder says it stopped.
      const stopped = new Promise<void>((done, failed) => {
        recorder.onstop = () => done();
        recorder.onerror = () => failed(new Error('The recorder failed'));
      });
      if (video) {
        // A video that had to start silent is heard by the recording.
        video.muted = false;
        video.pause();
        video.currentTime = 0;
        await within(
          new Promise<void>((done) => video.addEventListener('seeked', () => done(), { once: true })),
          5000,
          'The video could not be rewound',
        );
        await video.play().catch(() => {});
      }
      // One file in one piece: the recorder hands it all over when it stops.
      recorder.start();
      stopSound = startSound();
      const replayed = chart && content.chart !== undefined;
      if (replayed) await run(replayMs, true);
      const length = video ? Math.min(video.duration || VIDEO_SECONDS, VIDEO_SECONDS) * 1000 : 0;
      await run(Math.max(length - (replayed ? replayMs : 0), replayed ? TAIL_MS : HOLD_MS), false);
      stopSound();
      // The fade of the sound and the last frames are given time before the recorder stops.
      await run(FLUSH_MS, false);
      recorder.stop();
      await stopped;
      for (const track of stream.getVideoTracks()) track.stop();
      if (hidden) throw new MediaError('The tab was hidden while recording, so the video was not saved');
      const file = new Blob(parts, { type: `video/${kind.extension}` });
      if (file.size === 0) throw new Error('The recording is empty');
      const name = fileNameOf(content.name, kind.extension);
      const saveAgain = () => saveAs(file, name);
      saveAgain();
      notices.fileSaved(`Video of ${content.name} saved`, toast, saveAgain);
      inbox.file(`Video of ${content.name}`, saveAgain);
      if (kind.extension !== 'mp4') setProblem('Made as WebM: this browser cannot record an MP4');
    } catch (error) {
      stopSound();
      notices.actionFailed(
        `The video of ${content.name} could not be made`,
        error instanceof MediaError ? error.message : 'Try again, or save the picture',
        toast,
      );
    } finally {
      document.removeEventListener('visibilitychange', watch);
      onRecording(false);
      setBusy(null);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    // Made inside the press, so the video's sound may play in the preview.
    const graph = mix();
    try {
      setProblem(null);
      const read = await readMedia(file);
      const video = read.source instanceof HTMLVideoElement ? read.source : null;
      if (video) {
        route(graph, video);
        // Heard where the browser allows it; else it plays silent until the sound is turned on.
        await video.play().catch(async () => {
          video.muted = true;
          await video.play().catch(() => {});
        });
      }
      setMedia(read);
      setTheme('custom');
    } catch (error) {
      setProblem(error instanceof MediaError ? error.message : 'The file could not be read as a picture or a video');
    }
  };

  const uploadSound = async (file: File | undefined) => {
    if (!file) return;
    try {
      setProblem(null);
      setSound(await readSound(file, mix()));
    } catch (error) {
      setProblem(error instanceof MediaError ? error.message : 'The file could not be read as a sound');
    }
  };

  /** Turns the preview's sound on or off; on, a video that had to start silent is heard. */
  const toggleHear = () => {
    const next = !hear;
    setHear(next);
    const graph = mix();
    graph.speakers.gain.value = next ? 1 : 0;
    if (next && media?.source instanceof HTMLVideoElement) {
      media.source.muted = false;
      void media.source.play().catch(() => {});
    }
  };

  const ready = state === 'ready' && busy === null;
  const canRecord = moving || (chart && content.chart !== undefined);
  const tile =
    'relative isolate aspect-video cursor-pointer overflow-hidden rounded-control transition duration-200 ease-ui';
  const outline = (chosen: boolean) => (
    // The outline lies over the picture: white on the chosen one.
    <span
      aria-hidden
      className={cn(
        'absolute inset-0 rounded-control inset-ring',
        chosen ? 'inset-ring-2 inset-ring-white' : 'inset-ring-line',
      )}
    />
  );

  return (
    <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-3 lg:overflow-hidden">
      <div className="flex min-w-0 flex-col justify-center gap-3 p-5 lg:col-span-2">
        <div className="relative overflow-hidden rounded-panel bg-well inset-ring inset-ring-line">
          <canvas
            ref={canvas}
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            role="img"
            aria-label={`${content.title}, ${content.subtitle}: ${content.value}`}
            className="block aspect-video h-auto w-full"
          />
          {/* Not on screen: the mono family of the page is read from it for the card. */}
          <span ref={number} aria-hidden className="num sr-only" />
          {state === 'failed' ? (
            <p role="alert" className="absolute inset-0 flex items-center justify-center bg-well text-meta text-neg">
              The card could not be drawn: its picture did not load
            </p>
          ) : null}
        </div>
        <p role="status" className={cn('min-h-4.5 text-meta', problem ? 'text-neg' : 'text-fg-muted')}>
          {problem ?? (busy === 'video' ? 'Recording the card' : busy === 'replay' ? 'Replaying' : '')}
        </p>
      </div>

      <div className="flex min-h-0 flex-col border-line border-t lg:border-t-0 lg:border-l">
        <div className="flex min-h-0 flex-1 flex-col gap-5 p-5 lg:overflow-y-auto">
          <div className="flex flex-col gap-2">
            <span className={LABEL}>Background</span>
            <div className="grid grid-cols-3 gap-2">
              {THEMES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === theme}
                  onClick={() => setTheme(item.id)}
                  className={cn(tile, item.id !== theme && 'opacity-70 hover:opacity-100')}
                >
                  <NextImage
                    src={backgroundOf(item.id, content.loss, false)}
                    alt=""
                    fill
                    sizes="140px"
                    className="-z-10 object-cover"
                  />
                  <span className="absolute inset-x-0 bottom-0 bg-canvas/70 px-2 py-0.5 text-left font-medium text-meta text-white">
                    {item.label}
                  </span>
                  {outline(item.id === theme)}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={theme === 'custom'}
                // A file that is already there is chosen again; with none, or when it is the one shown, another is asked for.
                onClick={() => (media && theme !== 'custom' ? setTheme('custom') : picker.current?.click())}
                className={cn(
                  tile,
                  'flex flex-col items-center justify-center gap-1 bg-fill-2 text-fg-soft hover:text-white',
                )}
              >
                <Upload aria-hidden className="size-4" />
                <span className="font-medium text-meta">{media ? 'Your media' : 'Upload'}</span>
                {outline(theme === 'custom')}
              </button>
            </div>
            <input
              ref={picker}
              type="file"
              accept={BACKGROUND_TYPES}
              aria-label="Upload a picture or a video for the background"
              className="sr-only"
              onChange={(event) => {
                void upload(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <input
              ref={soundPicker}
              type="file"
              accept={SOUND_TYPES}
              aria-label="Upload a sound for the video"
              className="sr-only"
              onChange={(event) => {
                void uploadSound(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </div>

          {/* The choices of how the card looks, as rows split by hairlines, with no card around them. */}
          <div className="flex flex-col divide-y divide-line-soft border-line-soft border-y">
            <div className="flex min-h-12 items-center justify-between gap-3 py-2">
              <span className="text-fg">Picture</span>
              <Segmented aria-label="Picture" value={blur} onValueChange={setBlur} options={BLUR_OPTIONS} />
            </div>
            {hasChart ? (
              <div className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span className="text-fg">{content.calendar ? 'Calendar' : 'Chart'}</span>
                <div className="flex items-center gap-2.5">
                  {content.chart ? (
                    <Button variant="chip" size="sm" disabled={!ready || !chart} onClick={() => void replay()}>
                      <Play aria-hidden />
                      Replay
                    </Button>
                  ) : null}
                  <Switch aria-label="Show it on the card" checked={chart} onCheckedChange={setChart} />
                </div>
              </div>
            ) : null}
            {canRecord ? (
              // The sound of the video (owner, 2026-10-24): one the user puts under it, with the video's own, and
              // whether the preview is heard.
              <div className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span className="shrink-0 text-fg">Sound</span>
                <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
                  {sound ? (
                    <Button
                      variant="chip"
                      size="sm"
                      className="min-w-0 max-w-44 shrink"
                      title={sound.name}
                      onClick={() => setSound(null)}
                    >
                      <span className="truncate">{sound.name}</span>
                      <X aria-hidden />
                      <span className="sr-only">Remove the sound</span>
                    </Button>
                  ) : (
                    <Button
                      variant="chip"
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => soundPicker.current?.click()}
                    >
                      <Music aria-hidden />
                      Add sound
                    </Button>
                  )}
                  <Tooltip content={hear ? 'Mute the preview' : 'Hear the preview'}>
                    <Button
                      variant="icon"
                      size="icon"
                      aria-label={hear ? 'Mute the preview' : 'Hear the preview'}
                      aria-pressed={hear}
                      onClick={toggleHear}
                    >
                      {hear ? <Volume2 aria-hidden /> : <VolumeX aria-hidden />}
                    </Button>
                  </Tooltip>
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <span className={LABEL}>Figures</span>
            <div className="flex flex-wrap gap-1.5">
              {[...content.stats, ...(referral ? [{ label: REFERRAL, value: '' }] : [])].map((stat) => {
                const shown = !hidden.includes(stat.label);
                return (
                  <button
                    key={stat.label}
                    type="button"
                    aria-pressed={shown}
                    onClick={() =>
                      setHidden((before) =>
                        shown ? [...before, stat.label] : before.filter((label) => label !== stat.label),
                      )
                    }
                    className={cn(
                      'num h-7.5 cursor-pointer rounded-full px-3 font-medium text-meta transition-colors duration-200 ease-ui inset-ring inset-ring-line',
                      shown ? 'bg-fill-5 text-white' : 'text-fg-dim line-through hover:text-white',
                    )}
                  >
                    {stat.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* The ways to take the card away, in one row (owner, 2026-10-15): Share and Copy as icons, then Video and
            "Save PNG", the light primary, side by side at the end. */}
        <footer className="flex shrink-0 items-center gap-2 border-line border-t p-4">
          {canShare ? (
            <Tooltip content="Share">
              <Button variant="icon" size="icon" aria-label="Share" disabled={!ready} onClick={() => void share()}>
                <Share2 aria-hidden />
              </Button>
            </Tooltip>
          ) : null}
          <Tooltip content={copied.copied ? 'Copied' : 'Copy the image'}>
            <Button
              variant="icon"
              size="icon"
              aria-label={copied.copied ? 'Copied' : 'Copy the image'}
              disabled={!ready}
              onClick={() => void copied.run()}
            >
              {copied.copied ? <Check aria-hidden className="text-pos" /> : <Copy aria-hidden />}
            </Button>
          </Tooltip>
          <Tooltip
            content={
              canRecord ? 'Record the replay or the video behind the card, as an MP4' : 'Needs a chart or a video'
            }
          >
            {/* The two wide buttons share the row evenly whatever their words, so a longer label never pushes the
                other out of the dialog (owner, 2026-10-24). */}
            <span className="flex min-w-0 flex-1 basis-0">
              <Button
                variant="chip"
                size="lg"
                className="min-w-0 flex-1"
                disabled={!ready || !canRecord}
                aria-busy={busy === 'video'}
                onClick={() => void record()}
              >
                {busy === 'video' ? <LoaderCircle aria-hidden className="animate-spin" /> : <Film aria-hidden />}
                {/* The word stays while it records, so the row never moves; the spinner and the status line under the
                    card say it is recording. */}
                <span className="truncate">Video</span>
              </Button>
            </span>
          </Tooltip>
          <Button size="lg" className="min-w-0 flex-1 basis-0" disabled={!ready} onClick={() => void saved.run()}>
            {saved.copied ? <Check aria-hidden className="text-pos" /> : <Download aria-hidden />}
            <span className="truncate">{saved.copied ? 'Saved' : 'Save PNG'}</span>
          </Button>
        </footer>
      </div>
    </div>
  );
}

type ShareCardProps = {
  /** What the card says, or null while the figures it needs are missing: the button is then off. */
  content: CardContent | null;
  /** In a row of a table the button is its icon alone. */
  compact?: boolean;
  /** Told when the dialog opens and closes, so a part of the card that is costly to read is read only while open. */
  onOpenChange?: (open: boolean) => void;
};

/**
 * The button that opens the share card of a result, after the card dialog of the earlier terminal (`invictus`,
 * branch `rebuild`, `web/components/app/card-dialog.tsx`): the card at the left and, in one column at the right,
 * its background, what it shows, and the ways to take it away. The card is drawn only while the dialog is open.
 */
export function ShareCard({ content, compact = false, onOpenChange }: ShareCardProps) {
  const [open, setOpenState] = useState(false);
  // A video being recorded would be lost with the dialog, so it stays open until the video is saved.
  const recording = useRef(false);
  const setOpen = (next: boolean) => {
    if (!next && recording.current) return;
    setOpenState(next);
    onOpenChange?.(next);
  };
  const button = compact ? (
    <Button variant="ghost" size="icon" aria-label="Share" disabled={content === null} onClick={() => setOpen(true)}>
      <ImageIcon aria-hidden />
    </Button>
  ) : (
    <Button variant="chip" size="lg" disabled={content === null} onClick={() => setOpen(true)}>
      <ImageIcon aria-hidden className="text-fg-soft" />
      Share
    </Button>
  );
  return (
    <>
      {compact ? <Tooltip content="Share this result">{button}</Tooltip> : button}
      {content ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            title={content.name}
            description="Share or save this result as an image or a video"
            className="h-auto max-w-5xl"
          >
            <CardStudio
              content={content}
              onRecording={(now) => {
                recording.current = now;
              }}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
