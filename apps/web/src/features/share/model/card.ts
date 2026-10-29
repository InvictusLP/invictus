// The share card: what it says, which picture is behind it, and how it is drawn. The card is drawn in the browser on
// a canvas from the figures already on screen, so making one costs no request.

/** The pictures a card can stand on, in the order they are offered. Each has one for a gain and one for a loss. */
export const THEMES = [
  { id: 'whale', label: 'Whale' },
  { id: 'colossus', label: 'Colossus' },
  { id: 'monster', label: 'Monster' },
  { id: 'treasure', label: 'Treasure' },
  { id: 'voyage', label: 'Voyage' },
] as const;
export type Theme = (typeof THEMES)[number]['id'];

/** The picture of a theme in `public/`: the one for a loss or for a gain, blurred or sharp. */
export const backgroundOf = (theme: Theme, loss: boolean, blur: boolean) =>
  `/images/pnl/${blur ? 'blurred' : 'raw'}/${theme}/${loss ? 'loss' : 'profit'}.webp`;

export type CardStat = { label: string; value: string };

/**
 * The chart of a card. A line is a result that runs on from day to day. A price is the price around one position, as
 * a part of the price it was opened at: the points before `lead` are the market before the position, `lead` is the
 * point it was opened at, and `low` and `high` are the ends of the range it was opened with. Both can be replayed.
 */
type CardChart =
  | { kind: 'line'; values: readonly (number | null)[] }
  | {
      /**
       * A position replayed as candles (owner, 2026-10-24, after the replays traders share): a few candles of the
       * market before it, quick, then the range opening out of the price it was opened at, then the position's own
       * candles. Each candle has the seconds since the position opened, which the clock of the card runs through
       * smoothly, and the position's net result at its close, already written; before the opening the time is zero
       * and the result is the zero of its currency. `low` and
       * `high` are the ends of its range on the scale of the candles; `events` are what the user did, at their candle.
       */
      kind: 'candles';
      candles: readonly { open: number; high: number; low: number; close: number }[];
      lead: number;
      low: number;
      high: number;
      seconds: readonly number[];
      results: readonly string[];
      events: readonly { candle: number; kind: 'add' | 'claim'; label: string }[];
    }
  | {
      kind: 'price';
      prices: readonly number[];
      lead: number;
      low: number;
      high: number;
    };

/** A month as a grid of days, Monday first: how many places come before the first day, then each day. */
type CardCalendar = {
  lead: number;
  days: readonly { day: number; text: string; tone: 'gain' | 'loss' | 'none' }[];
};

/** What a card says. Every figure is text that is already formatted: the card writes it and computes nothing. */
export type CardContent = {
  /** The name of the card in its dialog, and of the file it is saved as. */
  name: string;
  /** The small line above the title: the period, or what kind of result this is. */
  eyebrow: string;
  /** What the result is of: "Realized PnL", or a pair. */
  title: string;
  subtitle: string;
  /** The result, signed, and whether it is a loss: a loss is drawn in the colour of one, on the picture for one. */
  value: string;
  loss: boolean;
  /** The code of the currency its amounts are written in: `USD`, `IDR`. */
  currency: string;
  /** Up to four figures along the bottom. A user may hide any of them. */
  stats: readonly CardStat[];
  /** When the figures were read, as text. */
  stamp: string;
  chart?: CardChart;
  calendar?: CardCalendar;
  /**
   * The tokens of the pair, whose avatars a candle replay throws as coins (owner, 2026-10-24): each its logo, or the
   * first letter of its symbol where it has none or it does not load, as the avatars of the terminal are.
   */
  coins?: readonly { symbol: string; logo: string | null }[];
};

/** The figures a card shows: its own, less the ones the user hid, four at most (five on a card of a month). */
export const shownStats = (stats: readonly CardStat[], hidden: readonly string[], most = 4) =>
  stats.filter((stat) => !hidden.includes(stat.label)).slice(0, most);

/** The address a card points to: the site, or the user's referral link on it when they keep it on the card. */
// The code is written as it is kept, letters and digits in their own case (owner, 2026-10-24: not in capitals).
export const linkOf = (referral: string | null) => (referral ? `invictus.trade/@${referral}` : 'invictus.trade');

/** A file name from the name of a card: `invictus-realized-pnl-30d.png`. */
export const fileNameOf = (name: string, extension = 'png') =>
  `invictus-${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}.${extension}`;

/**
 * The points of a chart that a replay has reached: `progress` runs from 0 to 1, and the last point is a part of the
 * way between two values, so the line grows smoothly. Gaps stay gaps.
 */
export const reached = (values: readonly (number | null)[], progress: number): (number | null)[] => {
  const upTo = Math.min(Math.max(progress, 0), 1) * (values.length - 1);
  const whole = Math.floor(upTo);
  const points = values.slice(0, whole + 1);
  const from = values[whole];
  const to = values[whole + 1];
  if (upTo > whole && from !== null && from !== undefined && to !== null && to !== undefined)
    points.push(from + (to - from) * (upTo - whole));
  return points;
};

export const CARD_WIDTH = 1920;
export const CARD_HEIGHT = 1080;
const EDGE = 96;
/** The place of the chart or the calendar: the right half, between the head and the figures along the bottom. */
const PLOT = { left: 1000, top: 236, right: CARD_WIDTH - EDGE, bottom: 800 };

type Picture = CanvasImageSource & { width: number; height: number };
export type CardPaint = {
  background: Picture;
  /** The logo, already white. */
  logo: Picture;
  /** The families of the interface text and of numbers, as the page resolved them. */
  sans: string;
  mono: string;
  /** Colours of the design tokens, read from the page so a theme carries into the card. */
  white: string;
  dark: string;
  gain: string;
  lossColor: string;
  /** The logos of the seven chains, for the foot of the card. A logo that did not load is left out. */
  chains: readonly Picture[];
  /** The avatars of the pair's tokens, for the coins of a candle replay: a logo, or a letter on `raised`. */
  coins: readonly { letter: string; picture: Picture | null }[];
  raised: string;
  soft: string;
};

export type CardOptions = {
  hidden: readonly string[];
  /** Whether the chart or the calendar of the card is drawn. */
  chart: boolean;
  /** How far a replay of the chart has come, from 0 to 1. A card that is not replaying is at 1. */
  progress: number;
  /** A blur for a picture that has no blurred version of its own: the user's. Zero for none. */
  blur: number;
  /** The address in the foot of the card (`linkOf`). */
  link: string;
};

/** What the drawing of a chart needs of the card it is on. */
type Plot = {
  ctx: CanvasRenderingContext2D;
  text: (words: string, x: number, y: number, font: string, alpha?: number, align?: CanvasTextAlign) => void;
  fill: (color: string, alpha: number, draw: () => void) => void;
  tone: string;
  white: string;
  dark: string;
  gain: string;
  loss: string;
  mono: string;
  progress: number;
};

const clamp = (value: number) => Math.min(Math.max(value, 0), 1);

/** A result running on from day to day: a smooth line with its own colour fading out under it, and no dot. */
function drawLine(plot: Plot, chart: Extract<CardChart, { kind: 'line' }>) {
  const { ctx, fill, tone, white } = plot;
  const width = PLOT.right - PLOT.left;
  const height = PLOT.bottom - PLOT.top;
  const known = chart.values.filter((value): value is number => value !== null);
  const low = Math.min(...known, 0);
  const span = Math.max(...known, 0) - low || 1;
  const last = Math.max(chart.values.length - 1, 1);
  const x = (index: number) => PLOT.left + (index / last) * width;
  const y = (value: number) => PLOT.bottom - ((value - low) / span) * height;
  const values = reached(chart.values, plot.progress);

  // Three faint lines to read the height against, and the line of zero.
  for (const part of [0.25, 0.5, 0.75])
    fill(white, 0.07, () => ctx.fillRect(PLOT.left, PLOT.top + height * part, width, 2));
  fill(white, 0.28, () => ctx.fillRect(PLOT.left, y(0) - 1, width, 2));

  // The points the replay has reached; the last of them lies between two days.
  const points = values.flatMap((value, index) =>
    value === null
      ? []
      : [{ x: x(index === values.length - 1 ? Math.min(plot.progress * last, last) : index), y: y(value), index }],
  );
  const first = points[0];
  const end = points[points.length - 1];
  if (!first || !end) return;
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    points.slice(1).forEach((point, at) => {
      const before = points[at] ?? point;
      const middle = (before.x + point.x) / 2;
      ctx.bezierCurveTo(middle, before.y, middle, point.y, point.x, point.y);
    });
  };
  trace();
  ctx.lineTo(end.x, y(0));
  ctx.lineTo(first.x, y(0));
  ctx.closePath();
  const shade = ctx.createLinearGradient(0, PLOT.top, 0, PLOT.bottom);
  shade.addColorStop(0, tone);
  shade.addColorStop(1, 'transparent');
  ctx.fillStyle = shade;
  ctx.globalAlpha = 0.34;
  ctx.fill();
  ctx.globalAlpha = 1;
  trace();
  ctx.lineWidth = 6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = tone;
  ctx.stroke();

  // No dot on the line, replayed or at rest (owner, 2026-10-15): a clean line and its shade.
}

/** How long a stretch of the position takes on a replay, against a stretch in its range at the busiest pace. */
const OUT_OF_RANGE_PACE = 0.22;
const QUIET_PACE = 0.6;

/**
 * Where a replay of a position stands, as a part of the way from its opening to its close, after `run` of its time
 * (owner, 2026-10-15: fast where the price is out of range, slow to medium where it earns). Each step between two
 * points takes a time of its own: a step out of the range is quick, as it earns nothing; a step in the range takes
 * longer the more the price moves in it, the moves being what trades and so what pays the fees. The answer is the
 * inverse of those times, so the line slows where the position earns and hurries where it does not.
 */
export const heldAt = (prices: readonly number[], lead: number, low: number, high: number, run: number) => {
  const steps = prices.slice(lead + 1).map((price, index) => {
    const before = prices[lead + index] ?? price;
    const inside = price >= low && price <= high && before >= low && before <= high;
    return { inside, move: Math.abs(price - before) / (before || 1) };
  });
  if (steps.length === 0) return 0;
  const busiest = Math.max(...steps.map((step) => (step.inside ? step.move : 0)), 1e-12);
  const times = steps.map((step) =>
    step.inside ? QUIET_PACE + (1 - QUIET_PACE) * Math.min(step.move / busiest, 1) : OUT_OF_RANGE_PACE,
  );
  const total = times.reduce((sum, time) => sum + time, 0);
  let left = clamp(run) * total;
  for (const [index, time] of times.entries()) {
    if (left <= time) return (index + left / time) / steps.length;
    left -= time;
  }
  return 1;
};

/** The parts of a replay: the market before the position draws in, then the range opens, then the position runs. */
const MARKET = 0.32;
const OPENING = 0.46;
/** An ease that starts fast and settles, for the range as it opens. */
const settle = (part: number) => 1 - (1 - part) ** 3;

/**
 * The price around one position, after the share cards of trading terminals (owner, 2026-10-15: rebuilt so a shared
 * replay tells the story). First the market before the position draws in as a faint white sparkline, up to the
 * price the position was opened at; then the range opens out of that price to its two ends, with a dashed line where
 * the position starts; then the price runs on in the colour of the result over a shade that fades out, quickly where
 * it is out of the range and slower where it earns (`heldAt`). The end glows; there are no dots and no labels on the
 * chart (owner, 2026-10-15).
 */
function drawPrice(plot: Plot, chart: Extract<CardChart, { kind: 'price' }>) {
  const { ctx, fill, white, tone } = plot;
  const width = PLOT.right - PLOT.left;
  const height = PLOT.bottom - PLOT.top;
  const last = Math.max(chart.prices.length - 1, 1);
  const lead = Math.min(Math.max(chart.lead, 0), last);
  const lowest = Math.min(...chart.prices, chart.low);
  const highest = Math.max(...chart.prices, chart.high);
  // Room above and below, so the line never touches the edge of its plate.
  const room = (highest - lowest) * 0.16 || 0.01;
  const x = (index: number) => PLOT.left + (index / last) * width;
  const y = (value: number) => PLOT.bottom - ((value - (lowest - room)) / (highest - lowest + room * 2)) * height;
  const market = clamp(plot.progress / MARKET);
  const opened = settle(clamp((plot.progress - MARKET) / (OPENING - MARKET)));
  const run = clamp((plot.progress - OPENING) / (1 - OPENING));
  const start = x(lead);
  const level = y(chart.prices[lead] ?? 1);

  /** The points from `from` up to the place `to`, which may lie between two points. */
  const pointsTo = (from: number, to: number) => {
    const whole = Math.floor(to);
    const points = chart.prices.slice(from, whole + 1).map((value, index) => ({ x: x(from + index), y: y(value) }));
    const next = chart.prices[whole + 1];
    const at = chart.prices[whole];
    if (next !== undefined && at !== undefined && to > whole)
      points.push({ x: x(to), y: y(at + (next - at) * (to - whole)) });
    return points;
  };
  // A smooth path: each bend is a curve whose handles lie halfway between two points.
  const trace = (points: readonly { x: number; y: number }[]) => {
    const first = points[0];
    if (!first || points.length < 2) return false;
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    points.slice(1).forEach((point, at) => {
      const before = points[at] ?? point;
      const middle = (before.x + point.x) / 2;
      ctx.bezierCurveTo(middle, before.y, middle, point.y, point.x, point.y);
    });
    return true;
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // The level the result is read against, faint across the whole plate.
  fill(white, 0.06, () => {
    for (const part of [0.25, 0.5, 0.75]) ctx.fillRect(PLOT.left, PLOT.top + height * part, width, 2);
  });

  // The market before the position: a faint white sparkline that draws in up to the opening price.
  const before = pointsTo(0, market * lead);
  if (trace(before)) {
    ctx.lineWidth = 3.5;
    fill(white, 0.5, () => ctx.stroke());
  }

  // The range, from where the position starts to the right edge: a faint band whose ends grow out of the opening.
  if (opened > 0) {
    const top = level + (y(chart.high) - level) * opened;
    const bottom = level + (y(chart.low) - level) * opened;
    const band = ctx.createLinearGradient(0, top, 0, bottom);
    band.addColorStop(0, white);
    band.addColorStop(0.5, 'transparent');
    band.addColorStop(1, white);
    ctx.fillStyle = band;
    ctx.globalAlpha = 0.08 * opened;
    ctx.fillRect(start, top, PLOT.right - start, bottom - top);
    ctx.globalAlpha = 1;
    fill(white, 0.34 * opened, () => {
      ctx.fillRect(start, top - 1, PLOT.right - start, 2);
      ctx.fillRect(start, bottom - 1, PLOT.right - start, 2);
    });
    // Where the position starts, from the top of the plate to its foot.
    ctx.setLineDash([3, 9]);
    fill(white, 0.3 * opened, () => {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(start, PLOT.top);
      ctx.lineTo(start, PLOT.bottom);
      ctx.stroke();
    });
    ctx.setLineDash([]);
  }

  // The position itself, in the colour of its result, over a shade.
  const held =
    run > 0 ? pointsTo(lead, lead + heldAt(chart.prices, lead, chart.low, chart.high, run) * (last - lead)) : [];
  const head = held[held.length - 1];
  if (head && trace(held)) {
    ctx.lineTo(head.x, PLOT.bottom);
    ctx.lineTo(start, PLOT.bottom);
    ctx.closePath();
    // The shade starts at the highest the line goes, so it is as strong under a low line as under a high one.
    const shade = ctx.createLinearGradient(0, y(highest), 0, PLOT.bottom);
    shade.addColorStop(0, tone);
    shade.addColorStop(1, 'transparent');
    ctx.fillStyle = shade;
    ctx.globalAlpha = 0.26;
    ctx.fill();
    ctx.globalAlpha = 1;
    trace(held);
    ctx.lineWidth = 5;
    ctx.strokeStyle = tone;
    ctx.stroke();
    // The end of the line glows, as it is drawn and at rest.
    const glow = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 34);
    glow.addColorStop(0, tone);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(head.x - 34, head.y - 34, 68, 68);
    ctx.globalAlpha = 1;
  }
}

/** How long a candle replay runs, so a coin falls at the same speed in the preview and in the video. */
export const CANDLE_REPLAY_MS = 9000;
/**
 * The parts of a candle replay (owner, 2026-10-24): the few candles of the market before the position go by quickly,
 * then the range opens out of the opening price, then the position's candles run to its close.
 */
const CANDLE_MARKET = 0.1;
const CANDLE_OPENING = 0.18;
/** The place of a candle replay: the empty right of the card, beside the words, with no plate (owner, 2026-10-24). */
const CANDLE_AREA = { left: 960, top: 200, right: CARD_WIDTH - EDGE, bottom: 810 };

/**
 * The time a position had run, as a clock in hours: `04:12:18`, and `123:04:05` past 99 hours. It is never turned into
 * days (owner, 2026-10-24): the hours keep counting, with as many digits as they need.
 */
export const clockOf = (seconds: number) => {
  // A time that could not be read is shown as no time, never as `NaN`.
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
};

/** Where a candle replay stands, as a place along its candles: quick up to the opening, held while the range opens. */
export const candleAt = (chart: Extract<CardChart, { kind: 'candles' }>, progress: number) => {
  const last = Math.max(chart.candles.length - 1, 0);
  const lead = Math.min(Math.max(chart.lead, 0), last);
  if (progress < CANDLE_MARKET) return lead * (progress / CANDLE_MARKET);
  if (progress < CANDLE_OPENING) return lead;
  return lead + (last - lead) * clamp((progress - CANDLE_OPENING) / (1 - CANDLE_OPENING));
};

/** The progress at which a candle replay reaches a candle: the inverse of `candleAt` after the opening. */
const progressAt = (chart: Extract<CardChart, { kind: 'candles' }>, candle: number) => {
  const last = Math.max(chart.candles.length - 1, 1);
  const lead = Math.min(Math.max(chart.lead, 0), last);
  return CANDLE_OPENING + ((candle - lead) / Math.max(last - lead, 1)) * (1 - CANDLE_OPENING);
};

/** A number from 0 to 1 that is always the same for the same seed: the coins of a burst fly the same way each time. */
const seeded = (seed: number) => {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
};

/** How long a burst of coins lasts, in seconds, and how many coins a claim and an add throw. */
const BURST_SECONDS = 1.8;
const COINS = { claim: 16, add: 10 } as const;

type Coin = CardPaint['coins'][number];

/** A coin: the avatar of one of the pair's tokens, its logo in a circle, or the first letter of its symbol. */
function drawCoin(ctx: CanvasRenderingContext2D, coin: Coin, paint: CardPaint, size: number) {
  const radius = size / 2;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  if (coin.picture) {
    ctx.save();
    ctx.clip();
    ctx.drawImage(coin.picture, -radius, -radius, size, size);
    ctx.restore();
  } else {
    ctx.fillStyle = paint.raised;
    ctx.fill();
    ctx.font = `600 ${Math.round(size * 0.5)}px ${paint.sans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = paint.soft;
    ctx.fillText(coin.letter, 0, 1);
    ctx.textBaseline = 'alphabetic';
  }
  // A ring, so a coin reads on any picture.
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
  ctx.stroke();
}

/**
 * A position replayed as candles (owner, 2026-10-24): in the empty right of the card, straight on the picture, with no plate,
 * no grid, no labels and no depth. The few candles of the market before the position are faint and quick; then the
 * range opens out of the opening price to its two ends, as a panel expands; then each candle of the position is in
 * the colour of its move, the one being formed growing from its open to its close. Where the user added liquidity or
 * claimed fees, coins burst out of the price and fall, with what was done beside it.
 */
function drawCandles(plot: Plot, chart: Extract<CardChart, { kind: 'candles' }>, paint: CardPaint) {
  const { ctx, fill, white } = plot;
  const count = chart.candles.length;
  if (count === 0) return;
  const area = CANDLE_AREA;
  const at = candleAt(chart, plot.progress);
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  const lowest = Math.min(chart.low, ...chart.candles.map((candle) => candle.low));
  const highest = Math.max(chart.high, ...chart.candles.map((candle) => candle.high));
  const room = (highest - lowest) * 0.06 || 0.01;
  const y = (value: number) => area.bottom - ((value - (lowest - room)) / (highest - lowest + room * 2)) * height;
  const slot = width / count;
  const body = Math.max(3, slot * 0.62);
  const centreOf = (index: number) => area.left + slot * index + slot / 2;
  const lead = Math.min(Math.max(chart.lead, 0), count - 1);

  // The range, from the candle the position opened in to the right edge: it opens out of the opening price.
  const opened = settle(clamp((plot.progress - CANDLE_MARKET) / (CANDLE_OPENING - CANDLE_MARKET)));
  if (opened > 0) {
    const start = centreOf(lead) - slot / 2;
    const level = y(chart.candles[lead]?.open ?? (chart.low + chart.high) / 2);
    const top = level + (y(chart.high) - level) * opened;
    const bottom = level + (y(chart.low) - level) * opened;
    fill(white, 0.07 * opened, () => ctx.fillRect(start, top, area.right - start, bottom - top));
    fill(white, 0.32 * opened, () => {
      ctx.fillRect(start, top - 1, area.right - start, 2);
      ctx.fillRect(start, bottom - 1, area.right - start, 2);
    });
  }

  const whole = Math.floor(at);
  const part = at - whole;
  let head: { x: number; y: number } | null = null;
  for (let index = 0; index <= Math.min(whole + 1, count - 1); index += 1) {
    const candle = chart.candles[index];
    if (!candle) continue;
    // The next candle is being formed: its close runs from its open towards where it ends.
    const forming = index === whole + 1;
    if (forming && part <= 0) break;
    const close = forming ? candle.open + (candle.close - candle.open) * part : candle.close;
    const high = forming
      ? Math.max(candle.open, close) + (candle.high - Math.max(candle.open, candle.close)) * part
      : candle.high;
    const low = forming
      ? Math.min(candle.open, close) - (Math.min(candle.open, candle.close) - candle.low) * part
      : candle.low;
    const market = index < lead;
    const color = market ? white : close >= candle.open ? plot.gain : plot.loss;
    const centre = centreOf(index);
    const top = y(Math.max(candle.open, close));
    fill(color, market ? 0.4 : 1, () => {
      ctx.fillRect(centre - 1.5, y(high), 3, Math.max(y(low) - y(high), 1));
      ctx.fillRect(centre - body / 2, top, body, Math.max(y(Math.min(candle.open, close)) - top, 3));
    });
    if (!market) head = { x: centre, y: y(close) };
  }
  if (head) {
    const glow = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 40);
    glow.addColorStop(0, plot.tone);
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(head.x - 40, head.y - 40, 80, 80);
    ctx.globalAlpha = 1;
  }

  // The bursts: each starts when the replay reaches its candle, and its coins fly up and out, spin and fall. A card at
  // rest has none, so a picture of it never holds coins in the air.
  if (plot.progress >= 1) return;
  chart.events.forEach((event, eventIndex) => {
    const candle = chart.candles[event.candle];
    if (!candle) return;
    const seconds = (plot.progress - progressAt(chart, event.candle)) * (CANDLE_REPLAY_MS / 1000);
    if (seconds < 0 || seconds > BURST_SECONDS) return;
    const x = centreOf(event.candle);
    const from = y(candle.close);
    const fade = 1 - clamp((seconds - BURST_SECONDS * 0.6) / (BURST_SECONDS * 0.4));
    for (let coin = 0; coin < COINS[event.kind]; coin += 1) {
      const seed = eventIndex * 97 + coin;
      const angle = -Math.PI / 2 + (seeded(seed) - 0.5) * Math.PI * 1.1;
      const speed = 520 + seeded(seed + 0.5) * 680;
      const born = seeded(seed + 0.25) * 0.18;
      const t = seconds - born;
      if (t <= 0) continue;
      const size = 34 + seeded(seed + 0.75) * 22;
      // The spin of a coin is its width turning; it is never drawn thinner than a sliver.
      const turn = Math.max(Math.abs(Math.cos(t * (6 + seeded(seed + 0.1) * 6))), 0.18);
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.translate(x + Math.cos(angle) * speed * t, from + Math.sin(angle) * speed * t + 0.5 * 2200 * t * t);
      ctx.scale(turn, 1);
      const avatar = paint.coins[coin % Math.max(paint.coins.length, 1)];
      if (avatar) drawCoin(ctx, avatar, paint, size);
      ctx.restore();
    }
    // What was done, in a chip above the price, while its coins fly.
    ctx.font = `600 26px ${plot.mono}`;
    const chip = ctx.measureText(event.label).width + 32;
    // Kept inside the card when the price is near its edge.
    const middle = Math.min(Math.max(x, area.left + chip / 2), CARD_WIDTH - EDGE / 2 - chip / 2);
    const top = Math.max(from - 84, 130);
    fill(plot.dark, 0.78 * fade, () => {
      ctx.beginPath();
      ctx.roundRect(middle - chip / 2, top, chip, 44, 22);
      ctx.fill();
    });
    plot.text(event.label, middle, top + 31, `600 26px ${plot.mono}`, fade, 'center');
  });
}

/**
 * Draws a card. The picture covers the card and is darkened, more so at the left where the text stands, so the text
 * keeps its contrast on any picture. Numbers are in the mono family; the result is in the colour of a gain or a loss
 * and carries its sign.
 */
export function drawCard(ctx: CanvasRenderingContext2D, content: CardContent, paint: CardPaint, options: CardOptions) {
  const { background, logo, sans, mono, white, dark } = paint;
  const tone = content.loss ? paint.lossColor : paint.gain;
  ctx.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // The picture, scaled to cover. A blurred picture is drawn a little larger, so its soft edge is off the card.
  if (background.width > 0 && background.height > 0) {
    const scale = Math.max(CARD_WIDTH / background.width, CARD_HEIGHT / background.height) * (options.blur ? 1.08 : 1);
    const width = background.width * scale;
    const height = background.height * scale;
    ctx.filter = options.blur ? `blur(${options.blur}px)` : 'none';
    ctx.drawImage(background, (CARD_WIDTH - width) / 2, (CARD_HEIGHT - height) / 2, width, height);
    ctx.filter = 'none';
  }

  // The whole picture a little darker, then a shade that fades out from the left, where the text stands, and one
  // that fades out from the bottom, where the figures stand.
  ctx.fillStyle = dark;
  ctx.globalAlpha = 0.3;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  const shade = (x0: number, y0: number, x1: number, y1: number, alpha: number) => {
    const fade = ctx.createLinearGradient(x0, y0, x1, y1);
    fade.addColorStop(0, dark);
    fade.addColorStop(1, 'transparent');
    ctx.fillStyle = fade;
    ctx.globalAlpha = alpha;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  };
  shade(0, 0, CARD_WIDTH * 0.7, 0, 0.8);
  shade(0, CARD_HEIGHT, 0, CARD_HEIGHT * 0.6, 0.75);
  ctx.globalAlpha = 1;

  const text = (words: string, x: number, y: number, font: string, alpha = 1, align: CanvasTextAlign = 'left') => {
    ctx.font = font;
    ctx.textAlign = align;
    ctx.fillStyle = white;
    ctx.globalAlpha = alpha;
    ctx.fillText(words, x, y);
    ctx.globalAlpha = 1;
  };
  const fill = (color: string, alpha: number, draw: () => void) => {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    draw();
    ctx.globalAlpha = 1;
  };

  text(content.stamp, CARD_WIDTH - EDGE, 112, `500 22px ${mono}`, 0.7, 'right');

  // A card of a month is the month itself, across the whole card (owner, 2026-10-15): its name and year with the
  // result at the right above it, and no text beside it. Every other card has its words at the left and its chart at
  // the right.
  const wide = options.chart && content.calendar !== undefined;
  // A candle replay (owner, 2026-10-24): the time the position has run and its result move with the candles.
  const candles = options.chart && content.chart?.kind === 'candles' ? content.chart : null;
  if (candles) {
    drawCandles(
      { ctx, text, fill, tone, white, dark, mono, gain: paint.gain, loss: paint.lossColor, progress: options.progress },
      candles,
      paint,
    );
    const place = candleAt(candles, options.progress);
    const index = Math.min(Math.floor(place), candles.candles.length - 1);
    const opened = index >= candles.lead;
    // The clock runs on between two candles, so it ticks as the candle forms.
    const since = candles.seconds[index] ?? 0;
    const next = candles.seconds[index + 1] ?? since;
    const result = candles.results[index] ?? '';
    const losing = opened && result.startsWith('-');
    text('TIME', EDGE, 236, `500 24px ${mono}`, 0.65);
    text(clockOf(opened ? since + (next - since) * (place - index) : 0), EDGE, 306, `600 64px ${mono}`);
    text(content.eyebrow.toUpperCase(), EDGE, 386, `500 24px ${mono}`, 0.65);
    text(content.title, EDGE, 462, `600 72px ${sans}`);
    text(content.subtitle, EDGE, 508, `500 28px ${sans}`, 0.75);
    text(`${losing ? 'LOSS' : 'PROFIT'} (${content.currency})`, EDGE, 584, `500 24px ${mono}`, 0.65);
    ctx.font = `600 128px ${mono}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = !opened ? white : losing ? paint.lossColor : paint.gain;
    ctx.fillText(result, EDGE - 4, 714);
  } else if (wide) {
    text(content.title.toUpperCase(), EDGE, 226, `500 24px ${mono}`, 0.7);
    text(content.eyebrow, EDGE, 300, `600 68px ${sans}`);
    ctx.font = `600 96px ${mono}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = tone;
    ctx.fillText(content.value, CARD_WIDTH - EDGE, 300);
  } else {
    text(content.eyebrow.toUpperCase(), EDGE, 268, `500 24px ${mono}`, 0.7);
    text(content.title, EDGE, 352, `600 76px ${sans}`);
    text(content.subtitle, EDGE, 404, `500 28px ${sans}`, 0.75);
    ctx.font = `600 132px ${mono}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = tone;
    ctx.fillText(content.value, EDGE - 4, 568);
  }

  const area = wide ? { left: EDGE + 36, top: 372, right: CARD_WIDTH - EDGE - 36, bottom: 790 } : PLOT;
  const width = area.right - area.left;
  const height = area.bottom - area.top;
  if (options.chart && (content.chart || content.calendar) && !candles) {
    // A plate behind the chart, so its lines read on any picture. A candle replay stands on the picture itself.
    fill(dark, 0.42, () => {
      ctx.beginPath();
      ctx.roundRect(area.left - 36, area.top - 36, width + 72, height + 72, 28);
      ctx.fill();
    });
  }

  if (options.chart && content.chart) {
    const env: Plot = {
      ctx,
      text,
      fill,
      tone,
      white,
      dark,
      mono,
      gain: paint.gain,
      loss: paint.lossColor,
      progress: options.progress,
    };
    if (content.chart.kind === 'line') drawLine(env, content.chart);
    else if (content.chart.kind === 'price') drawPrice(env, content.chart);
  }

  if (options.chart && content.calendar) {
    const { calendar } = content;
    const gap = 10;
    const cell = (width - gap * 6) / 7;
    const rows = Math.ceil((calendar.lead + calendar.days.length) / 7);
    const cellHeight = Math.min((height - 34 - gap * (rows - 1)) / rows, cell);
    ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].forEach((name, index) => {
      text(name, area.left + index * (cell + gap) + cell / 2, area.top + 8, `500 18px ${mono}`, 0.6, 'center');
    });
    calendar.days.forEach((entry, index) => {
      const place = calendar.lead + index;
      const left = area.left + (place % 7) * (cell + gap);
      const top = area.top + 34 + Math.floor(place / 7) * (cellHeight + gap);
      const color = entry.tone === 'gain' ? paint.gain : entry.tone === 'loss' ? paint.lossColor : white;
      fill(color, entry.tone === 'none' ? 0.07 : 0.3, () => {
        ctx.beginPath();
        ctx.roundRect(left, top, cell, cellHeight, 12);
        ctx.fill();
      });
      text(String(entry.day), left + 12, top + 26, `500 17px ${mono}`, entry.tone === 'none' ? 0.45 : 0.8);
      if (entry.text)
        text(entry.text, left + cell / 2, top + cellHeight / 2 + 14, `600 ${wide ? 26 : 21}px ${mono}`, 1, 'center');
    });
  }

  const stats = shownStats(content.stats, options.hidden, content.calendar ? 5 : 4);
  const column = (CARD_WIDTH - EDGE * 2) / Math.max(stats.length, 1);
  stats.forEach((stat, index) => {
    const centre = EDGE + column * index + column / 2;
    text(stat.value, centre, 900, `600 36px ${mono}`, 1, 'center');
    text(stat.label.toUpperCase(), centre, 942, `500 18px ${mono}`, 0.6, 'center');
    if (index > 0) fill(white, 0.16, () => ctx.fillRect(EDGE + column * index, 866, 2, 84));
  });

  // The foot (owner, 2026-10-15): the seven chains the terminal trades on, and where to find it, with the user's
  // referral when they keep it on the card.
  const size = 34;
  paint.chains.forEach((chain, index) => {
    const x = EDGE + index * (size - 6);
    fill(dark, 1, () => {
      ctx.beginPath();
      ctx.arc(x + size / 2, 1012, size / 2 + 3, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.save();
    ctx.beginPath();
    ctx.arc(x + size / 2, 1012, size / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(chain, x, 1012 - size / 2, size, size);
    ctx.restore();
  });
  text(options.link, CARD_WIDTH - EDGE, 1021, `500 26px ${mono}`, 0.85, 'right');

  // The logo is drawn last, over the chart and any coin, with a soft shadow, so it stays clear on any picture
  // (owner, 2026-10-24).
  const logoHeight = 52;
  ctx.save();
  ctx.shadowColor = dark;
  ctx.shadowBlur = 18;
  ctx.drawImage(logo, EDGE, 76, (logo.width / logo.height) * logoHeight, logoHeight);
  ctx.restore();
}
