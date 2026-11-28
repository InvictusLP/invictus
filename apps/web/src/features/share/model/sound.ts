import { checkFile, LIMITS, MediaError, within } from './media';

/** A local sound streamed by the media element, never decoded into a whole-file AudioBuffer. */
export type Sound = {
  name: string;
  audio: HTMLAudioElement;
  gain: GainNode;
  fade?: ReturnType<typeof setTimeout>;
  dispose: () => void;
};

export const readSound = async (file: File, context: AudioContext): Promise<Sound> => {
  const { type } = await checkFile(file, 'sound');
  const url = URL.createObjectURL(new Blob([file], { type }));
  const audio = document.createElement('audio');
  let source: MediaElementAudioSourceNode | undefined;
  let sound: Sound | undefined;
  const dispose = () => {
    clearTimeout(sound?.fade);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    source?.disconnect();
    sound?.gain.disconnect();
    URL.revokeObjectURL(url);
  };
  try {
    audio.preload = 'metadata';
    await within(
      new Promise<void>((done, failed) => {
        audio.onloadedmetadata = () => done();
        audio.onerror = () => failed(new MediaError('The sound could not be read'));
        audio.src = url;
      }),
      20_000,
      'The sound took too long to open',
    );
    if (!Number.isFinite(audio.duration) || audio.duration <= 0)
      throw new MediaError('The sound has no readable length');
    if (audio.duration > LIMITS.soundSeconds) throw new MediaError('The sound is longer than ten minutes');
    source = context.createMediaElementSource(audio);
    const gain = context.createGain();
    source.connect(gain);
    sound = { name: file.name.slice(0, 64), audio, gain, dispose };
    return sound;
  } catch (error) {
    dispose();
    throw error;
  } finally {
    audio.onloadedmetadata = null;
    audio.onerror = null;
  }
};
