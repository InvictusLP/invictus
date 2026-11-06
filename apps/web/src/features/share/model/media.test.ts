import { describe, expect, it } from 'vitest';
import { checkFile, LIMITS, MediaError, within } from './media';

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));
const file = (bytes: readonly number[], name = 'card') =>
  new File([Uint8Array.from([...bytes, ...new Array<number>(64).fill(0)])], name);
const PNG = Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);
const ftyp = (brand: string) => [0, 0, 0, 0x18, ...ascii('ftyp'), ...ascii(brand), 0, 0, 2, 0];
const riff = (form: string) => [...ascii('RIFF'), 0, 0, 0, 0, ...ascii(form)];
const WEBM = [
  0x1a,
  0x45,
  0xdf,
  0xa3,
  0x9f,
  0x42,
  0x86,
  0x81,
  0x01,
  0x42,
  0xf7,
  0x81,
  0x01,
  0x42,
  0xf2,
  0x81,
  0x04,
  0x42,
  0xf3,
  0x81,
  0x08,
  0x42,
  0x82,
  0x84,
  ...ascii('webm'),
];

describe('a file offered as a background', () => {
  it.each([
    ['png', PNG, 'image', 'image/png'],
    ['jpeg', [0xff, 0xd8, 0xff, 0xe0], 'image', 'image/jpeg'],
    ['gif', ascii('GIF89a'), 'image', 'image/gif'],
    ['webp', riff('WEBP'), 'image', 'image/webp'],
    ['avif', ftyp('avif'), 'image', 'image/avif'],
    ['mp4', ftyp('isom'), 'video', 'video/mp4'],
    ['mov', ftyp('qt  '), 'video', 'video/quicktime'],
    ['webm', WEBM, 'video', 'video/webm'],
  ])('takes a %s by its bytes', async (_name, bytes, kind, type) => {
    expect(await checkFile(file(bytes), 'background')).toEqual({ kind, type });
  });

  it('refuses a text, an SVG and a sound, whatever the name says', async () => {
    const svg = ascii('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expect(checkFile(file(ascii('hello'), 'card.png'), 'background')).rejects.toThrow(MediaError);
    await expect(checkFile(file(svg, 'card.png'), 'background')).rejects.toThrow(MediaError);
    await expect(checkFile(file(riff('WAVE'), 'card.png'), 'background')).rejects.toThrow(
      'Choose a picture or a video',
    );
  });

  it('refuses a file over the limit of its kind', async () => {
    const big = file(PNG);
    Object.defineProperty(big, 'size', { value: LIMITS.image + 1 });
    await expect(checkFile(big, 'background')).rejects.toThrow('larger than 20 MB');
  });
});

describe('a file offered as a sound', () => {
  it.each([
    ['wav', riff('WAVE'), 'audio/wav'],
    ['flac', ascii('fLaC'), 'audio/flac'],
    ['mp3', [0xff, 0xfb, 0x90, 0x00], 'audio/mpeg'],
    ['m4a', ftyp('M4A '), 'audio/mp4'],
    ['webm', WEBM, 'audio/webm'],
  ])('takes a %s', async (_name, bytes, type) => {
    expect(await checkFile(file(bytes), 'sound')).toEqual({ kind: 'audio', type });
  });

  it('refuses a picture', async () => {
    await expect(checkFile(file(PNG, 'song.mp3'), 'sound')).rejects.toThrow('Choose a sound file');
  });
});

describe('within', () => {
  it('answers with the work when it is done in time', async () => {
    await expect(within(Promise.resolve(7), 1000, 'too slow')).resolves.toBe(7);
  });

  it('fails with the reason when the work takes too long', async () => {
    const never = new Promise<number>(() => undefined);
    await expect(within(never, 10, 'The picture took too long to open')).rejects.toThrow(
      new MediaError('The picture took too long to open'),
    );
  });

  it('passes on the error of the work itself', async () => {
    await expect(within(Promise.reject(new Error('bad picture')), 1000, 'too slow')).rejects.toThrow('bad picture');
  });
});
