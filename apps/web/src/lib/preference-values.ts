import { isGasLimit, isPriceImpact, isRpcUrl, isSlippage, isSwapLoss, isZapRange } from './setting-values';
import { DEFAULT_SOUNDS, isSoundChoice, SOUND_EVENTS, type SoundChoice, type SoundEvent } from './sounds';

// What a user set for this browser, and the one place that decides whether stored or typed data is such a setting.
// Storage is not trusted: another script, an old version of the app or a user with the developer tools may have
// written anything there. Every field is checked by itself, and one that is wrong falls back to its default, so bad
// data can change no setting and cannot break the page.

export const ZAP_MAX_USD = 1_000_000;
/**
 * The ready slippages. `auto` (the default, owner 2026-10-22, ADR-0189) leaves it to the token's category: pegged 0.1%,
 * high and mid 0.5%, low and micro 1%, fresh 3%, raised by how far the token stepped in the last minute.
 */
export const SLIPPAGE_PERCENTS = ['auto', '0.1', '0.5', '1'] as const;
export const PRIORITIES = ['standard', 'priority', 'turbo'] as const;
export const DEADLINE_SECONDS = ['30', '60', '120', '300'] as const;
export const EXIT_ASSETS = ['auto', 'native', 'stable'] as const;
export const MAX_GAS_USD = ['1', '5', '20', 'off'] as const;
export const PRICE_IMPACT_PERCENTS = ['1', '3', '5'] as const;
/** The ready maximum swap losses (FR-092, ADR-0189; DRAFT, 0.5% until WP-26 sets the value). */
export const SWAP_LOSS_PERCENTS = ['0.1', '0.5', '1'] as const;
/**
 * The colour themes, by neutral names. `crimson` is the terminal as DESIGN.md describes it; the others are palettes
 * whose tokens are not written yet (`app/themes.css`).
 */
export const THEMES = ['crimson', 'cobalt', 'ice', 'mint', 'lime', 'rose', 'gold', 'slate'] as const;
const DENSITIES = ['comfortable', 'compact'] as const;
/** The sizes of the zap button of a pool row (owner, 2026-10-15); `ultra` fills its column and shows its amount. */
export const ZAP_SIZES = ['small', 'medium', 'large', 'ultra'] as const;
export type ZapSize = (typeof ZAP_SIZES)[number];
/**
 * What a zap from a list does once it is pressed (owner, 2026-10-15, "Click Zap Behavior"): stay on the list, open the
 * pool's workstation, or open it in a new tab.
 */
export const ZAP_AFTER = ['nothing', 'open', 'new-tab'] as const;
export type ZapAfter = (typeof ZAP_AFTER)[number];
export const CURRENCIES = ['usd', 'eur', 'idr'] as const;
/** A ready range of a deposit: its two edges in percent from the price, as `zapRangeLow` and `zapRangeHigh`. */
export type RangePreset = { low: string; high: string };
/** How many ready ranges there are (owner, 2026-10-22: five, each one the user's to change). */
export const RANGE_PRESET_COUNT = 5;
/** The ready ranges before a user changes them, from the lowest reach to the highest (owner, 2026-10-15). */
export const DEFAULT_RANGE_PRESETS: readonly RangePreset[] = [
  { low: '-50', high: '0' },
  { low: '-20', high: '0' },
  { low: '-10', high: '10' },
  { low: '-30', high: '30' },
  { low: '0', high: '50' },
];
export const LANGUAGES = ['en', 'id'] as const;
/** The chains a setting can be kept for, by the id the app uses for each. */
const SETTING_CHAINS = ['solana', 'ethereum', 'base', 'robinhood', 'bsc', 'arc', 'hyperevm'] as const;

export type Preferences = {
  /** Whether lists read their figures again every few seconds. */
  live: boolean;
  /** Whether amounts of money and of tokens are hidden on the portfolio, for a screen that others can see. */
  hideBalances: boolean;
  /** Whether the digits of a figure roll when it changes. The name is from when a change tinted the figure. */
  flash: boolean;
  /** The amount a "Zap" starts with, in whole US dollars. 0 means a zap opens the pool with no amount filled in. */
  zapUsd: number;
  /** How large the zap button of a pool row is. */
  zapSize: ZapSize;
  /** The columns of the pool list that are hidden, by id. */
  hiddenPoolColumns: string[];
  /** The most a price may move against a deposit, a zap or a withdrawal before it is refused, in percent, or `auto` by the token. */
  slippagePercent: string;
  /** The same for a swap (FR-092: its own slippage), in percent, or `auto` by the token's category (ADR-0189). */
  swapSlippagePercent: string;
  /** The most a swap may pay below the best route when that route fails and the next ones are tried (ADR-0189). */
  maxSwapLossPercent: string;
  /** Whether a deposit is called off when the pool's price leaves the tick it was quoted at before it lands (FR-092). */
  abortOnTickDrift: boolean;
  /** The most a trade may move the price before it is refused, in percent. */
  priceImpactPercent: string;
  /** Whether every transaction is shown for a last look before it is sent. */
  confirmTransactions: boolean;
  /** How much is paid for a transaction to be included sooner. */
  priority: (typeof PRIORITIES)[number];
  /**
   * Where a zap places its liquidity: the two edges of its range, each a signed distance from the price in percent.
   * `-10` and `10` is ten percent either side; `0` and `50` is from the price to fifty percent above it. The range
   * always holds the price: the lower edge is never above it and the upper edge never below it.
   */
  zapRangeLow: string;
  zapRangeHigh: string;
  /** The five ready ranges offered by the deposit panel and the settings, each a range a zap can hold. */
  rangePresets: readonly RangePreset[];
  /** How long a transaction may wait to be included before it is dropped, in seconds. */
  deadlineSeconds: (typeof DEADLINE_SECONDS)[number];
  /** Whether transactions are sent through a private route, out of sight of bots that trade ahead of them. */
  mevProtection: boolean;
  /** Whether a zap swaps the deposit to the ratio the pool needs before it adds liquidity. */
  zapAutoBalance: boolean;
  /** Whether a zap is held for a moment before it goes (on), or goes on one press (off, owner 2026-10-15). */
  zapHold: boolean;
  /** What a zap from a list does once it is pressed. */
  zapAfter: ZapAfter;
  /** Whether a native asset is wrapped and unwrapped by itself when a pool needs the wrapped token. */
  autoWrapNative: boolean;
  /** What a position is paid out in when it is closed. */
  exitAsset: (typeof EXIT_ASSETS)[number];
  /** The most a single transaction may cost in network fees, in US dollars; `off` is no limit. */
  maxGasUsd: string;
  /** Whether some native asset is kept back, so the wallet can always pay for its next transaction. */
  gasReserve: boolean;
  /** Which events the user is told about. */
  alertOutOfRange: boolean;
  alertNearEdge: boolean;
  alertFeesReady: boolean;
  alertTransactions: boolean;
  /** Whether an alert makes a sound. */
  alertSound: boolean;
  /** The sound of each kind of event, or `off` (owner, 2026-10-23: one choice per notification). */
  alertSounds: Record<SoundEvent, SoundChoice>;
  /** How the terminal looks and reads. */
  theme: (typeof THEMES)[number];
  density: (typeof DENSITIES)[number];
  currency: (typeof CURRENCIES)[number];
  language: (typeof LANGUAGES)[number];
  /** The block explorer chosen for a chain, by the chain's id. A chain that is not here uses its default. */
  explorers: Record<string, string>;
  /**
   * The RPC provider chosen for a chain, by the chain's id: a provider's id, or `custom` for the user's own endpoint.
   * A chain that is not here uses the fastest provider.
   */
  rpc: Record<string, string>;
  /** A user's own RPC endpoint for a chain, by the chain's id, used when the chain's choice is `custom`. */
  customRpc: Record<string, string>;
};

export const DEFAULT_PREFERENCES: Preferences = {
  live: true,
  hideBalances: false,
  flash: true,
  zapUsd: 100,
  zapSize: 'medium',
  hiddenPoolColumns: [],
  slippagePercent: 'auto',
  swapSlippagePercent: 'auto',
  maxSwapLossPercent: '0.5',
  abortOnTickDrift: true,
  priceImpactPercent: '3',
  confirmTransactions: true,
  priority: 'standard',
  zapRangeLow: '-10',
  zapRangeHigh: '10',
  rangePresets: DEFAULT_RANGE_PRESETS,
  deadlineSeconds: '60',
  mevProtection: true,
  zapAutoBalance: true,
  zapHold: true,
  zapAfter: 'open',
  autoWrapNative: true,
  exitAsset: 'auto',
  maxGasUsd: '5',
  gasReserve: true,
  alertOutOfRange: true,
  alertNearEdge: true,
  alertFeesReady: false,
  alertTransactions: true,
  alertSound: false,
  alertSounds: DEFAULT_SOUNDS,
  theme: 'crimson',
  density: 'comfortable',
  currency: 'usd',
  language: 'en',
  explorers: {},
  rpc: {},
  customRpc: {},
};

/** The settings that are on or off. */
type FlagKey = { [K in keyof Preferences]: Preferences[K] extends boolean ? K : never }[keyof Preferences];

/** The most stored text that is read at all. The settings are a few hundred characters. */
const MAX_STORED_LENGTH = 16_384;
/** An id of a column, an explorer or a provider: short, and of letters, digits, dots and dashes only. */
const isId = (text: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(text);

/** A map from a chain to text: only the chains this app has, and only text that passes `keep`. */
const chainMap = (value: unknown, keep: (text: string) => boolean): Record<string, string> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const found: Record<string, string> = {};
  for (const chain of SETTING_CHAINS) {
    // Read as an own property, so nothing inherited from a prototype is taken for a setting.
    const text = Object.hasOwn(value, chain) ? (value as Record<string, unknown>)[chain] : undefined;
    if (typeof text === 'string' && keep(text)) found[chain] = text;
  }
  return found;
};

/**
 * The settings in a text from storage, or in an object a control wants to keep. Whatever is not a valid setting is
 * replaced by its default; the result is always a complete, valid set.
 */
export const readPreferences = (text: string | null): Preferences => {
  const defaults = DEFAULT_PREFERENCES;
  if (!text || text.length > MAX_STORED_LENGTH) return defaults;
  let stored: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    stored = parsed as Record<string, unknown>;
  } catch {
    return defaults;
  }
  const own = (key: keyof Preferences) => (Object.hasOwn(stored, key) ? stored[key] : undefined);
  const flag = (key: FlagKey) => {
    const value = own(key);
    return typeof value === 'boolean' ? value : defaults[key];
  };
  const oneOf = <T extends string>(choices: readonly T[], value: unknown, fallback: T) =>
    choices.find((choice) => choice === value) ?? fallback;
  const textOf = (key: keyof Preferences, valid: (text: string) => boolean, fallback: string) => {
    const value = own(key);
    return typeof value === 'string' && valid(value) ? value : fallback;
  };

  const zap = own('zapUsd');
  const columns = own('hiddenPoolColumns');
  const low = own('zapRangeLow');
  const high = own('zapRangeHigh');
  // The two edges are one setting: either both are kept or neither.
  const range = typeof low === 'string' && typeof high === 'string' && isZapRange(low, high);
  // The five ready ranges are one setting too: all five are kept, or the defaults stand.
  const presets = own('rangePresets');
  const presetsValid =
    Array.isArray(presets) &&
    presets.length === RANGE_PRESET_COUNT &&
    presets.every(
      (preset: unknown) =>
        !!preset &&
        typeof preset === 'object' &&
        typeof (preset as RangePreset).low === 'string' &&
        typeof (preset as RangePreset).high === 'string' &&
        isZapRange((preset as RangePreset).low, (preset as RangePreset).high),
    );
  return {
    live: flag('live'),
    hideBalances: flag('hideBalances'),
    flash: flag('flash'),
    zapUsd: typeof zap === 'number' && Number.isInteger(zap) && zap >= 0 && zap <= ZAP_MAX_USD ? zap : defaults.zapUsd,
    hiddenPoolColumns: Array.isArray(columns)
      ? [...new Set(columns.filter((id): id is string => typeof id === 'string' && isId(id)))].slice(0, 32)
      : defaults.hiddenPoolColumns,
    slippagePercent: textOf('slippagePercent', (text) => text === 'auto' || isSlippage(text), defaults.slippagePercent),
    swapSlippagePercent: textOf(
      'swapSlippagePercent',
      (text) => text === 'auto' || isSlippage(text),
      defaults.swapSlippagePercent,
    ),
    maxSwapLossPercent: textOf('maxSwapLossPercent', isSwapLoss, defaults.maxSwapLossPercent),
    abortOnTickDrift: flag('abortOnTickDrift'),
    priceImpactPercent: textOf('priceImpactPercent', isPriceImpact, defaults.priceImpactPercent),
    confirmTransactions: flag('confirmTransactions'),
    priority: oneOf(PRIORITIES, own('priority'), defaults.priority),
    zapRangeLow: range ? (low as string) : defaults.zapRangeLow,
    zapRangeHigh: range ? (high as string) : defaults.zapRangeHigh,
    rangePresets: presetsValid
      ? (presets as RangePreset[]).map(({ low: presetLow, high: presetHigh }) => ({ low: presetLow, high: presetHigh }))
      : defaults.rangePresets,
    deadlineSeconds: oneOf(DEADLINE_SECONDS, own('deadlineSeconds'), defaults.deadlineSeconds),
    mevProtection: flag('mevProtection'),
    zapAutoBalance: flag('zapAutoBalance'),
    zapHold: flag('zapHold'),
    zapAfter: oneOf(ZAP_AFTER, own('zapAfter'), defaults.zapAfter),
    autoWrapNative: flag('autoWrapNative'),
    exitAsset: oneOf(EXIT_ASSETS, own('exitAsset'), defaults.exitAsset),
    maxGasUsd: textOf('maxGasUsd', (value) => value === 'off' || isGasLimit(value), defaults.maxGasUsd),
    gasReserve: flag('gasReserve'),
    alertOutOfRange: flag('alertOutOfRange'),
    alertNearEdge: flag('alertNearEdge'),
    alertFeesReady: flag('alertFeesReady'),
    alertTransactions: flag('alertTransactions'),
    alertSound: flag('alertSound'),
    alertSounds: (() => {
      // Each event keeps its own choice when it is a sound there is; any other keeps its default.
      const stored = own('alertSounds');
      const map =
        stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
      return Object.fromEntries(
        SOUND_EVENTS.map((event) => [event, isSoundChoice(map[event]) ? map[event] : defaults.alertSounds[event]]),
      ) as Record<SoundEvent, SoundChoice>;
    })(),
    theme: oneOf(THEMES, own('theme'), defaults.theme),
    density: oneOf(DENSITIES, own('density'), defaults.density),
    zapSize: oneOf(ZAP_SIZES, own('zapSize'), defaults.zapSize),
    currency: oneOf(CURRENCIES, own('currency'), defaults.currency),
    language: oneOf(LANGUAGES, own('language'), defaults.language),
    explorers: chainMap(own('explorers'), isId),
    rpc: chainMap(own('rpc'), isId),
    customRpc: chainMap(own('customRpc'), isRpcUrl),
  };
};

/** The speed an operation is sent at (contract `SPEEDS`), from the user's priority setting. */
export const speedOf = (priority: Preferences['priority']) =>
  priority === 'standard' ? ('standard' as const) : priority === 'priority' ? ('fast' as const) : ('turbo' as const);
