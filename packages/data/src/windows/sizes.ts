/** The rolling windows: their length and the size of the buckets that fill them, in seconds. */
export const WINDOWS = {
  '5m': { length: 300, bucket: 60 },
  '1h': { length: 3600, bucket: 60 },
  '6h': { length: 21_600, bucket: 3600 },
  '1d': { length: 86_400, bucket: 3600 },
} as const;
export type WindowId = keyof typeof WINDOWS;
export const WINDOW_IDS = Object.keys(WINDOWS) as WindowId[];

export const alignDown = (time: number, size: number) => time - (time % size);
