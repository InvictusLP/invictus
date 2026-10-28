// The sounds of the alerts (owner, 2026-10-23): each kind of event plays the sound the user chose for it, or none. The
// files are in `public/sounds`, each as Opus in WebM (small) and AAC in M4A for a browser that cannot play Opus.

/** The sounds there are, by the name of their file. */
export const SOUNDS = ['order-filled', 'chime', 'chirp', 'ding', 'pop', 'default'] as const;
export type Sound = (typeof SOUNDS)[number];

export const SOUND_LABEL: Record<Sound, string> = {
  'order-filled': 'Order filled',
  chime: 'Chime',
  chirp: 'Chirp',
  ding: 'Ding',
  pop: 'Pop',
  default: 'Default',
};

/** The events that can make a sound, each with its own choice. */
export const SOUND_EVENTS = ['trade-success', 'trade-failed', 'out-of-range', 'near-edge', 'fees-ready'] as const;
export type SoundEvent = (typeof SOUND_EVENTS)[number];
export type SoundChoice = Sound | 'off';

/**
 * What each event plays until the user picks another (owner, 2026-10-23: a successful trade is "order filled"). A
 * failed trade has no sound of its own yet and uses the default one.
 */
export const DEFAULT_SOUNDS: Record<SoundEvent, SoundChoice> = {
  'trade-success': 'order-filled',
  'trade-failed': 'default',
  'out-of-range': 'chime',
  'near-edge': 'ding',
  'fees-ready': 'pop',
};

export const isSoundChoice = (value: unknown): value is SoundChoice =>
  value === 'off' || SOUNDS.includes(value as Sound);

const VOLUME = 0.6;
const cache = new Map<Sound, HTMLAudioElement>();

/** The file this browser plays: Opus where it can, else AAC. */
const sourceOf = (sound: Sound) => {
  const probe = typeof Audio === 'undefined' ? null : new Audio();
  const opus = probe?.canPlayType('audio/webm; codecs="opus"') ?? '';
  return `/sounds/${sound}.${opus === '' ? 'm4a' : 'webm'}`;
};

/** Plays a sound once. A browser that blocks it (no gesture yet, muted tab) is left alone: an alert is never lost. */
export const playSound = (sound: Sound) => {
  if (typeof Audio === 'undefined') return;
  let audio = cache.get(sound);
  if (!audio) {
    audio = new Audio(sourceOf(sound));
    audio.preload = 'auto';
    audio.volume = VOLUME;
    cache.set(sound, audio);
  }
  audio.currentTime = 0;
  void audio.play().catch(() => {});
};

let rules: { enabled: boolean; choices: Record<SoundEvent, SoundChoice> } = {
  enabled: false,
  choices: DEFAULT_SOUNDS,
};

/** Which sounds are on, from the settings. Set by the alert center of the app. */
export const configureSounds = (next: typeof rules) => {
  rules = next;
};

/** Plays the sound of an event, when sounds are on and the event has one. */
export const soundFor = (event: SoundEvent) => {
  const choice = rules.choices[event];
  if (rules.enabled && choice !== 'off') playSound(choice);
};
