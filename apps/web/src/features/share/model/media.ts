// What a user may put behind a card or under its replay: a picture, a video or a sound of their own. A file never
// leaves the browser; it is only decoded here. Its kind is read from its first bytes, never from its name or the type
// the browser guessed, so a file renamed to look like a picture is refused. SVG is refused outright: it can carry
// script and would taint the canvas the card is drawn on.

export type MediaKind = 'image' | 'video' | 'audio';

/** The formats taken, by their signature in the first bytes of the file. `at` is where the signature starts. */
const SIGNATURES: readonly { kind: MediaKind; type: string; at: number; bytes: readonly (number | null)[] }[] = [
  { kind: 'image', type: 'image/png', at: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { kind: 'image', type: 'image/jpeg', at: 0, bytes: [0xff, 0xd8, 0xff] },
  { kind: 'image', type: 'image/gif', at: 0, bytes: [0x47, 0x49, 0x46, 0x38] },
  // RIFF....WEBP and RIFF....WAVE share their start; the four bytes between are the length.
  {
    kind: 'image',
    type: 'image/webp',
    at: 0,
    bytes: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
  },
  {
    kind: 'audio',
    type: 'audio/wav',
    at: 0,
    bytes: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x41, 0x56, 0x45],
  },
  // Matroska: WebM video, or WebM sound when it is offered as a sound.
  { kind: 'video', type: 'video/webm', at: 0, bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  { kind: 'audio', type: 'audio/ogg', at: 0, bytes: [0x4f, 0x67, 0x67, 0x53] },
  { kind: 'audio', type: 'audio/flac', at: 0, bytes: [0x66, 0x4c, 0x61, 0x43] },
  { kind: 'audio', type: 'audio/mpeg', at: 0, bytes: [0x49, 0x44, 0x33] },
  { kind: 'audio', type: 'audio/mpeg', at: 0, bytes: [0xff, 0xfb] },
  { kind: 'audio', type: 'audio/mpeg', at: 0, bytes: [0xff, 0xf3] },
  { kind: 'audio', type: 'audio/mpeg', at: 0, bytes: [0xff, 0xf2] },
];

/** ISO media (MP4, MOV, M4A, AVIF) says what it is in its `ftyp` box, after four bytes of length. */
const FTYP = [0x66, 0x74, 0x79, 0x70];
const BRANDS: Record<string, { kind: MediaKind; type: string }> = {
  avif: { kind: 'image', type: 'image/avif' },
  avis: { kind: 'image', type: 'image/avif' },
  'M4A ': { kind: 'audio', type: 'audio/mp4' },
  'qt  ': { kind: 'video', type: 'video/quicktime' },
};

const matches = (head: Uint8Array, at: number, bytes: readonly (number | null)[]) =>
  bytes.every((byte, index) => byte === null || head[at + index] === byte);

/** The kind and type of a file from its first bytes, or null when it is none of the formats taken. */
export const sniff = (head: Uint8Array): { kind: MediaKind; type: string } | null => {
  if (matches(head, 4, FTYP)) {
    const brand = String.fromCharCode(...head.slice(8, 12));
    return BRANDS[brand] ?? { kind: 'video', type: 'video/mp4' };
  }
  const known = SIGNATURES.find((item) => matches(head, item.at, item.bytes));
  return known ? { kind: known.kind, type: known.type } : null;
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
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const found = sniff(head);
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
  new Promise<T>((done, failed) => {
    const timer = setTimeout(() => failed(new MediaError(reason)), milliseconds);
    work.then(
      (value) => {
        clearTimeout(timer);
        done(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        failed(error);
      },
    );
  });
