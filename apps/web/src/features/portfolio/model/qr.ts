// A QR code of a wallet address, made here: no library for it is on the list of approved dependencies. It writes
// text of up to 58 bytes in byte mode at the highest level of error correction (H), which lets a mark stand in the
// middle of the code and the code still be read. That is version 5 (37 modules a side) or version 6 (41).

/** The two versions this encoder makes, with their layout at level H (ISO/IEC 18004, tables 7 and 9). */
const VERSIONS = [
  { size: 37, ecc: 22, blocks: [11, 11, 12, 12], align: 30 },
  { size: 41, ecc: 28, blocks: [15, 15, 15, 15], align: 34 },
] as const;

// The field of 256 elements the error correction is computed in: powers of 2 and their logarithms.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = value;
  EXP[power + 255] = value;
  LOG[value] = power;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
const multiply = (a: number, b: number) => (a && b ? (EXP[(LOG[a] ?? 0) + (LOG[b] ?? 0)] ?? 0) : 0);

/** The error correction codewords of one block of data: the remainder of its division by the generator. */
const correction = (data: readonly number[], count: number) => {
  let generator = [1];
  for (let degree = 0; degree < count; degree += 1) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((coefficient, at) => {
      next[at] = (next[at] ?? 0) ^ coefficient;
      next[at + 1] = (next[at + 1] ?? 0) ^ multiply(coefficient, EXP[degree] ?? 0);
    });
    generator = next;
  }
  const remainder = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ (remainder.shift() ?? 0);
    remainder.push(0);
    for (let at = 0; at < count; at += 1)
      remainder[at] = (remainder[at] ?? 0) ^ multiply(generator[at + 1] ?? 0, factor);
  }
  return remainder;
};

/** The eight ways a code may be masked: a module is flipped where the rule of the mask holds. */
const MASKS: ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

/** How hard a masked code is to read, by the four rules of the standard: the lower, the better. */
const penalty = (dark: boolean[][]) => {
  const size = dark.length;
  const at = (row: number, column: number) => dark[row]?.[column] ?? false;
  let score = 0;
  let count = 0;
  for (let a = 0; a < size; a += 1) {
    // Rule 1: five or more modules of one colour in a line, along rows and along columns.
    for (const line of [(b: number) => at(a, b), (b: number) => at(b, a)]) {
      let run = 1;
      for (let b = 1; b <= size; b += 1) {
        if (b < size && line(b) === line(b - 1)) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      // Rule 3: the pattern of a finder, 1 0 1 1 1 0 1, with four light modules on either side of it.
      for (let b = 0; b + 10 < size; b += 1) {
        const bits = Array.from({ length: 11 }, (_, offset) => (line(b + offset) ? '1' : '0')).join('');
        if (bits === '10111010000' || bits === '00001011101') score += 40;
      }
    }
    for (let b = 0; b < size; b += 1) {
      if (at(a, b)) count += 1;
      // Rule 2: a block of two by two modules of one colour.
      if (
        a + 1 < size &&
        b + 1 < size &&
        at(a, b) === at(a + 1, b) &&
        at(a, b) === at(a, b + 1) &&
        at(a, b) === at(a + 1, b + 1)
      )
        score += 3;
    }
  }
  // Rule 4: how far the share of dark modules is from a half, in steps of five percent.
  return score + Math.floor(Math.abs((count * 100) / (size * size) - 50) / 5) * 10;
};

export type QrCode = { size: number; dark: boolean[][] };

/**
 * The QR code of a text, or null when the text is longer than this encoder writes. `mask` fixes the mask instead of
 * choosing the one that reads best; it is there for the test, which compares each mask with a reference.
 */
export function qrCode(text: string, mask?: number): QrCode | null {
  const bytes = [...new TextEncoder().encode(text)];
  const version = VERSIONS.find(({ blocks }) => bytes.length <= blocks.reduce((sum, block) => sum + block, 0) - 2);
  if (!version) return null;
  const { size, ecc, blocks, align } = version;
  const capacity = blocks.reduce((sum, block) => sum + block, 0);

  // The data: the mode (bytes), how many there are, the bytes, an end mark, and filler up to the capacity.
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let at = length - 1; at >= 0; at -= 1) bits.push((value >> at) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let at = 0; at < bits.length; at += 8) data.push(Number.parseInt(bits.slice(at, at + 8).join(''), 2));
  for (let filler = 0xec; data.length < capacity; filler ^= 0xec ^ 0x11) data.push(filler);

  // The data is cut into blocks, each gets its error correction, and the two are woven together.
  let from = 0;
  const parts = blocks.map((length) => {
    const part = data.slice(from, from + length);
    from += length;
    return { part, check: correction(part, ecc) };
  });
  const stream: number[] = [];
  for (let at = 0; at < Math.max(...blocks); at += 1)
    for (const { part } of parts) if (at < part.length) stream.push(part[at] ?? 0);
  for (let at = 0; at < ecc; at += 1) for (const { check } of parts) stream.push(check[at] ?? 0);

  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, column: number, value: boolean) => {
    if (row < 0 || column < 0 || row >= size || column >= size) return;
    (dark[row] as boolean[])[column] = value;
    (fixed[row] as boolean[])[column] = true;
  };
  // The three finders with the light band around each, the two timing lines, and the alignment mark.
  for (const [top, left] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ] as const)
    for (let row = -1; row <= 7; row += 1)
      for (let column = -1; column <= 7; column += 1) {
        const ring = Math.max(Math.abs(row - 3), Math.abs(column - 3));
        set(top + row, left + column, ring <= 3 && ring !== 2);
      }
  for (let at = 8; at < size - 8; at += 1) {
    set(6, at, at % 2 === 0);
    set(at, 6, at % 2 === 0);
  }
  for (let row = -2; row <= 2; row += 1)
    for (let column = -2; column <= 2; column += 1)
      set(align + row, align + column, Math.max(Math.abs(row), Math.abs(column)) !== 1);
  // The places of the format, kept free of data, and the one module that is always dark.
  for (let at = 0; at <= 8; at += 1) {
    if (!fixed[8]?.[at]) set(8, at, false);
    if (!fixed[at]?.[8]) set(at, 8, false);
    if (at < 8) set(8, size - 1 - at, false);
    if (at < 7) set(size - 1 - at, 8, false);
  }
  set(size - 8, 8, true);

  // The stream is laid in columns of two modules, from the bottom right, going up and down in turn.
  let bit = 0;
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const row = up ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (fixed[row]?.[column]) continue;
        (dark[row] as boolean[])[column] = (((stream[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1) === 1;
        bit += 1;
      }
    }
  }

  /** The code with one mask laid over its data and the format written beside the finders. */
  const masked = (pattern: number) => {
    const rule = MASKS[pattern] ?? (() => false);
    const code = dark.map((line, row) =>
      line.map((value, column) => (fixed[row]?.[column] ? value : value !== rule(row, column))),
    );
    // The format: the level (H is 2) and the mask, with ten bits that correct it, under a fixed mask.
    const info = (0b10 << 3) | pattern;
    let rest = info << 10;
    for (let at = 14; at >= 10; at -= 1) if ((rest >> at) & 1) rest ^= 0x537 << (at - 10);
    const format = ((info << 10) | rest) ^ 0x5412;
    const put = (row: number, column: number, at: number) => {
      (code[row] as boolean[])[column] = ((format >> at) & 1) === 1;
    };
    for (let at = 0; at <= 5; at += 1) put(at, 8, at);
    put(7, 8, 6);
    put(8, 8, 7);
    put(8, 7, 8);
    for (let at = 9; at <= 14; at += 1) put(8, 14 - at, at);
    for (let at = 0; at <= 7; at += 1) put(8, size - 1 - at, at);
    for (let at = 8; at <= 14; at += 1) put(size - 15 + at, 8, at);
    return code;
  };
  if (mask !== undefined) return { size, dark: masked(mask) };
  const best = MASKS.map((_, pattern) => masked(pattern)).reduce((a, b) => (penalty(b) < penalty(a) ? b : a));
  return { size, dark: best };
}
