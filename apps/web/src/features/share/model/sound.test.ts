import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSound } from './sound';

const setup = (duration: number, fails: boolean | 'hang' = false) => {
  const audio = {
    duration,
    preload: '',
    onloadedmetadata: null as null | (() => void),
    onerror: null as null | (() => void),
    set src(_url: string) {
      if (fails === 'hang') return;
      queueMicrotask(() => (fails ? this.onerror?.() : this.onloadedmetadata?.()));
    },
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: vi.fn(),
  };
  vi.stubGlobal('document', { createElement: vi.fn(() => audio) });
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    createGain: vi.fn(() => ({ disconnect: vi.fn() })),
    createMediaElementSource: vi.fn(() => source),
    decodeAudioData: vi.fn(() => {
      throw new Error('Whole-file decoding must never run');
    }),
  };
  // A real WAV signature passes the existing file validation.
  const file = new File([Buffer.from(`RIFF\0\0\0\0WAVE${'\0'.repeat(64)}`)], 'sound.wav');
  return { audio, revoke, source, context, file };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('streamed sound', () => {
  it('routes an accepted sound without whole-file decoding and releases it', async () => {
    const { audio, context, file, source, revoke } = setup(600);
    const sound = await readSound(file, context as unknown as AudioContext);
    expect(context.decodeAudioData).not.toHaveBeenCalled();
    expect(context.createMediaElementSource).toHaveBeenCalledWith(audio);
    expect(audio.preload).toBe('metadata');
    sound.dispose();
    expect(audio.pause).toHaveBeenCalled();
    expect(audio.removeAttribute).toHaveBeenCalledWith('src');
    expect(audio.load).toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it.each([601, Infinity, NaN, 0, -1])('refuses length %s before connecting playback', async (duration) => {
    const { context, file, audio, revoke } = setup(duration);
    await expect(readSound(file, context as unknown as AudioContext)).rejects.toThrow();
    expect(context.decodeAudioData).not.toHaveBeenCalled();
    expect(context.createMediaElementSource).not.toHaveBeenCalled();
    expect(audio.removeAttribute).toHaveBeenCalledWith('src');
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('unloads a stalled media reader on timeout', async () => {
    const { context, file, audio, revoke } = setup(1, 'hang');
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const controller = new AbortController();
      queueMicrotask(() => controller.abort());
      return controller.signal;
    });
    await expect(readSound(file, context as unknown as AudioContext)).rejects.toThrow('took too long');
    expect(audio.removeAttribute).toHaveBeenCalledWith('src');
    expect(audio.load).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('releases an unreadable file', async () => {
    const { context, file, revoke } = setup(1, true);
    await expect(readSound(file, context as unknown as AudioContext)).rejects.toThrow('could not be read');
    expect(revoke).toHaveBeenCalledOnce();
  });
});
