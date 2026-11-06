// What a user may put behind a card or under its replay: a picture, a video or a sound of their own. A file never
// leaves the browser; it is only decoded here. Its kind is read from its bytes, never from its name or the type
// the browser guessed, so a file renamed to look like a picture is refused. SVG is refused outright: it can carry
// script and would taint the canvas the card is drawn on.

export type MediaKind = 'image' | 'video' | 'audio';

/**
 * The formats taken, by the type `file-type` reads from the bytes (its answer for Ogg and M4A is its own wording). Any
 * other type it finds, and a file it cannot tell, is refused.
 */
const TAKEN: Readonly<Record<string, { kind: MediaKind; type: string }>> = {
  'image/png': { kind: 'image', type: 'image/png' },
  'image/jpeg': { kind: 'image', type: 'image/jpeg' },
  'image/gif': { kind: 'image', type: 'image/gif' },
  'image/webp': { kind: 'image', type: 'image/webp' },
  'image/avif': { kind: 'image', type: 'image/avif' },
  // Matroska: WebM video, or WebM sound when it is offered as a sound.
  'video/webm': { kind: 'video', type: 'video/webm' },
  'video/mp4': { kind: 'video', type: 'video/mp4' },
  'video/quicktime': { kind: 'video', type: 'video/quicktime' },
  'audio/wav': { kind: 'audio', type: 'audio/wav' },
  'application/ogg': { kind: 'audio', type: 'audio/ogg' },
  'audio/flac': { kind: 'audio', type: 'audio/flac' },
  'audio/mpeg': { kind: 'audio', type: 'audio/mpeg' },
  'audio/x-m4a': { kind: 'audio', type: 'audio/mp4' },
};

/**
 * The kind and type of a file from its bytes, or null when it is none of the formats taken. The reader is loaded when
 * the first file is chosen, so it is not part of the page's first load.
 */
const sniff = async (file: Blob): Promise<{ kind: MediaKind; type: string } | null> => {
  const { fileTypeFromBlob } = await import('file-type');
  const found = await fileTypeFromBlob(file);
  return found ? (TAKEN[found.mime] ?? null) : null;
};

/** The largest file of each kind, and the largest picture or video frame, in bytes and pixels. */
export const LIMITS = {
  image: 20 * 1024 * 1024,
  video: 60 * 1024 * 1024,
  audio: 20 * 1024 * 1024,
  /** A side of a picture or a frame: beyond it, a small file can unpack to more memory than a tab has. */
  side: 8192,
  pixels: 40_000_000,
  /** The longest sound taken, in seconds; a card is recorded for thirty at most. */
  soundSeconds: 600,
} as const;

/** Why a file was refused, in words the dialog shows. */
export class MediaError extends Error {}

/**
 * Reads what a file is and checks it may be used for `want`: a background takes a picture or a video, a sound takes a
 * sound, or the sound of a WebM file. The type it returns is the one its bytes say, for the object it is read into.
 */
export const checkFile = async (file: File, want: 'background' | 'sound') => {
  const found = await sniff(file);
  if (!found) throw new MediaError('Not a picture, video or sound this card can use');
  // A WebM or an MP4 can hold sound only; offered as a sound, it is read as one.
  const kind = want === 'sound' && found.kind === 'video' ? 'audio' : found.kind;
  if (want === 'background' && kind === 'audio') throw new MediaError('Choose a picture or a video');
  if (want === 'sound' && kind !== 'audio') throw new MediaError('Choose a sound file: MP3, WAV, OGG or M4A');
  if (file.size > LIMITS[kind]) throw new MediaError(`The file is larger than ${LIMITS[kind] / 1024 / 1024} MB`);
  return { kind, type: kind === 'audio' && found.kind === 'video' ? found.type.replace('video', 'audio') : found.type };
};

/** Whether a picture or a frame of this size may be drawn. */
export const fitsCard = (width: number, height: number) =>
  width > 0 && height > 0 && width <= LIMITS.side && height <= LIMITS.side && width * height <= LIMITS.pixels;

/** A promise that fails after `milliseconds`: a file that hangs its decoder is given up on. */
export const within = <T>(work: Promise<T>, milliseconds: number, reason: string) =>
  Promise.race([
    work,
    new Promise<never>((_, failed) =>
      AbortSignal.timeout(milliseconds).addEventListener('abort', () => failed(new MediaError(reason)), { once: true }),
    ),
  ]);
