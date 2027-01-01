// Checks on an untrusted picture before its library unpacks it. Each library trusts parts of the
// file that ask for far more memory than the picture needs. A picture that follows its format
// passes, but for the rare one over a limit below: PNG rows, PNG chunks, or places to repair in a JPEG.
import { inflateSync } from 'node:zlib';

/** Each row of each pass costs pngjs buffers of its own, over 600 bytes however short the row. */
const MAX_PNG_ROWS = 250_000;
/** Each chunk costs pngjs objects of its own too. Encoders write some thousands of bytes in each. */
const MAX_PNG_CHUNKS = 100_000;
/** 256 colors of 3 bytes, the most a PNG palette holds. */
const MAX_PALETTE_BYTES = 768;
/**
 * Places in a JPEG's scans where jpeg-js could start a repair. By chance, one photo in hundreds has one.
 * The rest of the file is read again for each, so this also limits the time of the check.
 */
const MAX_REPAIRS = 2;
/** Samples per pixel, by PNG color type. */
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Where each Adam7 pass starts, and its steps: x, y, dx, dy. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

/** Throws when pngjs would use much more memory for this PNG than its (first) header says. */
export function guardPng(bytes: Buffer): void {
  const damaged = new Error('The PNG is damaged');
  if (bytes.length < 29) throw damaged;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const interlaced = bytes[28] === 1;
  const passes = interlaced ? interlacedPasses(width, height) : [{ width, height }];
  if (passes.reduce((rows, pass) => rows + pass.height, 0) > MAX_PNG_ROWS) throw tooLarge(width, height);
  // pngjs limits the data of a plain PNG itself, but not of an interlaced one.
  let headers = 0;
  let chunks = 0;
  let palette = 0;
  const data: Buffer[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (++chunks > MAX_PNG_CHUNKS || (type === 'IHDR' && ++headers > 1)) throw damaged;
    if (type === 'PLTE' && (palette += length) > MAX_PALETTE_BYTES) throw damaged;
    if (type === 'IDAT' && interlaced) data.push(bytes.subarray(at + 8, at + 8 + length));
    if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!interlaced) return;
  const depth = bytes[24]!;
  const channels = PNG_CHANNELS[bytes[25]!];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw damaged;
  // Every row of every pass, with its filter byte.
  const need = passes.reduce((size, pass) => size + pass.height * (1 + Math.ceil((pass.width * depth * channels) / 8)), 0);
  try {
    // The chunk has room for one byte more, so data that fits comes in one piece.
    inflateSync(Buffer.concat(data), { chunkSize: Math.max(64, need + 1), maxOutputLength: need });
  } catch {
    throw damaged;
  }
}

/**
 * Throws when jpeg-js would need more than `maxBytes` for this JPEG, or memory it doesn't count. The
 * reading below goes through the file as jpeg-js does, its repairs included: a stricter reader would
 * refuse photos that show, and one that reads differently could miss a frame.
 *
 * One of these repairs can start inside the data of a scan, and only decoding that data tells if it
 * does. So the path from each such place is followed too.
 */
export function guardJpeg(bytes: Uint8Array, maxBytes: number): void {
  const damaged = new Error('The JPEG is damaged');
  const u8 = (i: number): number => bytes[i] ?? 0;
  const u16 = (i: number): number => (u8(i) << 8) | u8(i + 1);
  const repairs: number[] = [];
  let framed = false;
  /** Reads segments from `at`. False when they end in bytes that stop jpeg-js. */
  const read = (at: number, repaired: boolean): boolean => {
    for (;;) {
      const marker = u16(at);
      at += 2;
      if (marker === 0xffd9) return true;
      if (marker === 0xff00) continue;
      if ((marker >= 0xffe0 && marker <= 0xffef) || marker === 0xfffe) at += Math.max(2, u16(at));
      else if (marker === 0xffdd || marker === 0xffdc) at += 4;
      else if (marker === 0xffdb) at = afterQuantTables(u8, at, at + u16(at));
      else if (marker === 0xffc4) at = afterHuffmanTables(u8, at, u16(at));
      else if (marker === 0xffda) {
        if (!framed) throw damaged;
        at = afterScan(bytes, at + 6 + 2 * u8(at + 2), (place) => {
          if (repaired || !isRepair(place)) return;
          if (repairs.push(place + 2 + u16(place + 2)) > MAX_REPAIRS) throw damaged;
        });
      } else if (marker >= 0xffc0 && marker <= 0xffc2) {
        const height = u16(at + 3);
        const width = u16(at + 5);
        const parts = Array.from({ length: u8(at + 7) }, (_, i) => ({ id: u8(at + 8 + 3 * i), h: u8(at + 9 + 3 * i) >> 4, v: u8(at + 9 + 3 * i) & 15 }));
        if (framed || !width || !height || !parts.length || parts.length > 4 || parts.some((p) => !p.h || !p.v)) throw damaged;
        if (jpegMemory(width, height, parts) > maxBytes) throw tooLarge(width, height);
        framed = true;
        at += 8 + 3 * parts.length;
      } else if (marker === 0xffff) at -= u8(at) === 0xff ? 0 : 1;
      else if (u8(at - 3) === 0xff && u8(at - 2) >= 0xc0 && u8(at - 2) <= 0xfe) at -= 3;
      else if (!repaired && isRepair(at - 2)) {
        repaired = true;
        at += u16(at);
      } else return false;
    }
  };
  /** A broken APP0 or APP1 header, which jpeg-js jumps over once in a file. */
  const isRepair = (at: number): boolean => (u16(at) === 0xe0 || u16(at) === 0xe1) && u8(at + 2 + u16(at + 2)) === 0xff;
  if (!read(2, false) || !framed) throw damaged;
  for (const at of repairs) read(at, true);
}

function tooLarge(width: number, height: number): Error {
  return new Error(`The image is too large to show (${width}×${height})`);
}

/** The size of each pass of an interlaced PNG that has pixels. */
function interlacedPasses(width: number, height: number): { width: number; height: number }[] {
  return ADAM7.map(([x, y, dx, dy]) => ({ width: Math.ceil((width - x) / dx), height: Math.ceil((height - y) / dy) })).filter((pass) => pass.width > 0 && pass.height > 0);
}

/**
 * The marker after a scan's data. In the data, 0xff comes only before a 0 or as a restart marker, and
 * right after those two is where jpeg-js can stop decoding: `onStop` gets each such place.
 */
function afterScan(bytes: Uint8Array, from: number, onStop: (at: number) => void): number {
  for (let i = from; (i = bytes.indexOf(0xff, i)) !== -1; i++) {
    const next = bytes[i + 1] ?? 0;
    if (next && (next < 0xd0 || next > 0xd7)) return i;
    onStop(i + 2);
  }
  return bytes.length;
}

/**
 * What jpeg-js counts for a frame before it gives the pixels: its blocks, lines, samples and pixels.
 * Of the parts with the same id it keeps the last, and uses that one for each of them.
 */
function jpegMemory(width: number, height: number, parts: { id: number; h: number; v: number }[]): number {
  const kept = new Map(parts.map((part) => [part.id, part]));
  const maxH = Math.max(...[...kept.values()].map((p) => p.h));
  const maxV = Math.max(...[...kept.values()].map((p) => p.v));
  let size = width * height * (parts.length + 4);
  for (const { h, v } of kept.values()) size += Math.ceil(width / 8 / maxH) * h * Math.ceil(height / 8 / maxV) * v * 256;
  for (const { id } of parts) {
    const { h, v } = kept.get(id)!;
    size += Math.ceil((Math.ceil(width / 8) * h) / maxH) * Math.ceil((Math.ceil(height / 8) * v) / maxV) * 64;
  }
  return size;
}

function afterQuantTables(u8: (i: number) => number, at: number, end: number): number {
  at += 2;
  while (at < end) at += u8(at) >> 4 ? 129 : 65;
  return at;
}

function afterHuffmanTables(u8: (i: number) => number, at: number, length: number): number {
  at += 2;
  for (let read = 2; read < length; ) {
    let table = 17;
    for (let i = 1; i <= 16; i++) table += u8(at + i);
    at += table;
    read += table;
  }
  return at;
}
