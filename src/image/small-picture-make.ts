import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import encodeWebp, { init } from '@jsquash/webp/encode.js';
import { GifReader } from 'omggif';
import { type Bitmap, resize } from './bitmap.js';
import { MAX_PIXELS, decodeImage, detectFormat } from './decode.js';

/** Longest side of the picture an agent gets, in pixels. */
export const SMALL_SIDE = 1568;
const QUALITY = 80;
/** A result bigger than this share of the original isn't worth the change. */
const WORTH_IT = 0.8;
/** Where a PNG's first header says whether it is interlaced. */
const INTERLACE_AT = 28;

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A JPEG's marker and what it holds. */
interface Segment {
  readonly kind: number;
  readonly data: Buffer;
}

export interface SmallPicture extends Size {
  /** WebP. */
  readonly bytes: Uint8Array;
  /** The size of the picture it was made from, the way up it is shown. */
  readonly from: Size;
}

/**
 * A PNG, JPEG or still GIF as a WebP of at most SMALL_SIDE, upright. Undefined when it stays as it is:
 * animated, interlaced, another format, or not worth it. Throws when it can't be read.
 */
export async function makeSmall(bytes: Uint8Array): Promise<SmallPicture | undefined> {
  const format = detectFormat(bytes);
  if (!format || format === 'svg' || !SAFE[format](bytes)) return undefined;
  const full = decodeImage(bytes, '', Infinity);
  const turn = format === 'jpeg' ? exifOrientation(bytes) : 1;
  const small = orient(shrink(full, SMALL_SIDE), turn);
  const webp = await encode(small);
  if (webp.length > bytes.length * WORTH_IT) return undefined;
  const from = turn >= 5 ? { width: full.height, height: full.width } : { width: full.width, height: full.height };
  return { bytes: webp, width: small.width, height: small.height, from };
}

/**
 * Not animated, and safe to unpack: pngjs unpacks an interlaced PNG with no limit, so a small file can take
 * gigabytes, and the last header (IHDR) of several counts for it. So every chunk is looked at, to the end.
 */
function isPlainPng(bytes: Uint8Array): boolean {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let headers = 0;
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const kind = b.toString('latin1', at + 4, at + 8);
    if (kind === 'acTL' || (kind === 'IHDR' && ++headers > 1)) return false;
  }
  return headers === 1 && b[INTERLACE_AT] === 0;
}

/** Headers of a real picture (jpeg-js makes rows for each component before it finds that there is no picture), in colors it reads right. */
function isPlainJpeg(bytes: Uint8Array): boolean {
  const segments = jpegSegments(bytes);
  const headers = segments.filter((s) => s.kind >= 0xc0 && s.kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(s.kind));
  const head = headers[0]?.data;
  if (!head || headers.length > 1 || head.length < 6) return false;
  const parts = head[5]!;
  // Its first byte: bits for each color.
  return head[0] === 8 && head.readUInt16BE(1) > 0 && head.readUInt16BE(3) > 0 && parts <= 4 && !(parts === 3 && storesRgb(head, segments));
}

/** RGB kept as it is, which jpeg-js takes for YCbCr: Adobe's marker says so (transform 0), or its components are named R, G and B. */
function storesRgb(head: Buffer, segments: readonly Segment[]): boolean {
  const adobe = segments.find((s) => s.kind === 0xee && s.data.toString('latin1', 0, 5) === 'Adobe');
  return adobe?.data[11] === 0 || String.fromCharCode(head[6] ?? 0, head[9] ?? 0, head[12] ?? 0) === 'RGB';
}

/** One frame, no larger than the limit: decode.ts checks the size of the screen, and a frame says its own. */
function isStillGif(bytes: Uint8Array): boolean {
  const gif = new GifReader(Buffer.from(bytes));
  if (gif.numFrames() !== 1) return false;
  const { width, height } = gif.frameInfo(0);
  return width * height <= MAX_PIXELS;
}

/** Each format's own check that the picture stands still and is safe to decode: a small file must not take gigabytes. */
const SAFE = { png: isPlainPng, jpeg: isPlainJpeg, gif: isStillGif } as const;

/** `src` at most `side` on its longest side, never larger. */
function shrink(src: Bitmap, side: number): Bitmap {
  const scale = side / Math.max(src.width, src.height);
  return scale < 1 ? resize(src, Math.round(src.width * scale), Math.round(src.height * scale)) : src;
}

/** A JPEG's EXIF orientation (1 to 8), 1 when it doesn't say. */
function exifOrientation(bytes: Uint8Array): number {
  const exif = jpegSegments(bytes).find((s) => s.kind === 0xe1 && s.data.toString('latin1', 0, 6) === 'Exif\0\0');
  return exif ? tiffOrientation(exif.data.subarray(6)) : 1;
}

/** What a JPEG says before its pixels, one marker each. */
function jpegSegments(bytes: Uint8Array): Segment[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Segment[] = [];
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + b.readUInt16BE(at + 2)) {
    // A marker may have more than one 0xff in front.
    while (b[at + 1] === 0xff && at + 5 <= b.length) at++;
    if (b[at + 1] === 0xda) break;
    out.push({ kind: b[at + 1]!, data: b.subarray(at + 4, at + 2 + b.readUInt16BE(at + 2)) });
  }
  return out;
}

function tiffOrientation(t: Buffer): number {
  if (t.length < 14) return 1;
  const little = t.toString('latin1', 0, 2) === 'II';
  const u16 = (at: number): number => (little ? t.readUInt16LE(at) : t.readUInt16BE(at));
  const first = little ? t.readUInt32LE(4) : t.readUInt32BE(4);
  if (first + 2 > t.length) return 1;
  const count = u16(first);
  for (let i = 0, at = first + 2; i < count && at + 12 <= t.length; i++, at += 12) {
    if (u16(at) !== 0x0112) continue;
    const said = u16(at + 8);
    return said >= 1 && said <= 8 ? said : 1;
  }
  return 1;
}

/** `src` turned and flipped the way EXIF orientation `how` says it is shown. */
function orient(src: Bitmap, how: number): Bitmap {
  if (how === 1) return src;
  const { width: sw, height: sh } = src;
  const [w, h] = how >= 5 ? [sh, sw] : [sw, sh];
  const from = new Uint32Array(src.data.buffer, src.data.byteOffset, sw * sh);
  const to = new Uint32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [a, b] = how >= 5 ? [y, x] : [x, y];
      const sx = how === 2 || how === 3 || how === 7 || how === 8 ? sw - 1 - a : a;
      const sy = how === 3 || how === 4 || how === 6 || how === 7 ? sh - 1 - b : b;
      to[y * w + x] = from[sy * sw + sx]!;
    }
  }
  return { width: w, height: h, data: new Uint8Array(to.buffer) };
}

let ready: Promise<unknown> | undefined;

async function encode(bmp: Bitmap): Promise<Uint8Array> {
  await (ready ??= init(encoderModule(), undefined));
  const data = new Uint8ClampedArray(bmp.data.buffer as ArrayBuffer, bmp.data.byteOffset, bmp.data.byteLength);
  return new Uint8Array(await encodeWebp({ data, width: bmp.width, height: bmp.height, colorSpace: 'srgb' } as Parameters<typeof encodeWebp>[0], { quality: QUALITY }));
}

/** The encoder from the disk: Node's fetch, which the package uses, doesn't read files. It takes the SIMD build where that runs, as `init` does. */
function encoderModule(): WebAssembly.Module {
  const wasm = (name: string): Buffer => readFileSync(createRequire(import.meta.url).resolve(`@jsquash/webp/codec/enc/${name}`));
  const simd = wasm('webp_enc_simd.wasm');
  return new WebAssembly.Module(new Uint8Array(WebAssembly.validate(new Uint8Array(simd)) ? simd : wasm('webp_enc.wasm')));
}
