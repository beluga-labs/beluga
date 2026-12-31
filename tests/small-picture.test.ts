import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { GifWriter } from 'omggif';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { pictureFileFor, pictureFor, smallerRead } from '../src/agent/pictures.js';
import { attachmentsDir, smallAttachmentsDir } from '../src/core/attachments.js';
import { MAX_PIXELS } from '../src/image/decode.js';
import { sizeInHead } from '../src/image/size.js';
import { configureSmallPictures, smallPicture } from '../src/image/small-picture.js';
import { makeSmall } from '../src/image/small-picture-make.js';

type Rgba = readonly [number, number, number, number];

/** Noise in PNG is big, so a smaller WebP is always worth it. The left third is `left`. */
function picture(width: number, height: number, left: Rgba): { width: number; height: number; data: Buffer } {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const n = (x * 7919 + y * 104_729) % 61;
      data.set(x < width / 3 ? left : [n, n, 200, 255], (y * width + x) * 4);
    }
  return { width, height, data };
}

function png(width: number, height: number, left: Rgba): Buffer {
  const p = picture(width, height, left);
  return PNG.sync.write(Object.assign(new PNG({ width, height }), { data: p.data }));
}

/** Bytes 0 to 4 are good row filters and good pixels, wherever a row starts. The seven passes have 15 rows for each 8 of the picture. */
function interlacedPng(width: number, height: number): Buffer {
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 1]);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  const rows = Buffer.from(Array.from({ length: width * height * 4 + (15 * height) / 8 }, (_, i) => ((i * 7919) % 61) % 5));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

/** A GIF of 8 × 8 whose only frame says another size. */
function gifWithFrame(width: number, height: number): Buffer {
  const out = Buffer.alloc(2000);
  const g = new GifWriter(out, 8, 8, { palette: [0, 0xffffff] });
  g.addFrame(0, 0, 8, 8, Array<number>(64).fill(1));
  const gif = out.subarray(0, g.end());
  const frame = gif.indexOf(Buffer.from([0x2c, 0, 0, 0, 0, 8, 0, 8, 0]));
  gif.writeUInt16LE(width, frame + 5);
  gif.writeUInt16LE(height, frame + 7);
  return gif;
}

/** A JPEG that says how it is turned, as a phone's does. */
function turnedJpeg(orientation: number): Buffer {
  const plain = jpeg.encode(picture(1800, 120, [255, 0, 0, 255]), 95).data;
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, body.length + 2]), body, plain.subarray(2)]);
}

async function pixels(webp: Uint8Array): Promise<(x: number, y: number) => number[]> {
  const { createRequire } = await import('node:module');
  const { default: decode, init } = await import('@jsquash/webp/decode.js');
  const wasm = readFileSync(createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm'));
  await (init as (m: WebAssembly.Module) => Promise<unknown>)(new WebAssembly.Module(new Uint8Array(wasm)));
  const img = await decode(new Uint8Array(webp).buffer as ArrayBuffer);
  return (x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
}

afterEach(() => configureSmallPictures(true));

describe('smaller pictures for agents', () => {
  it('fits the long side, keeps what is see-through, and turns a phone photo upright', async () => {
    const small = (await makeSmall(png(2000, 100, [0, 0, 0, 0])))!;
    expect(sizeInHead(Buffer.from(small.bytes))).toEqual({ w: 1568, h: 78 });
    expect((await pixels(small.bytes))(100, 40)[3]).toBe(0);

    // Orientation 6: shown a quarter turn clockwise, so what is on the left ends up on top.
    const photo = (await makeSmall(turnedJpeg(6)))!;
    expect([photo.width, photo.height, photo.from]).toEqual([105, 1568, { width: 120, height: 1800 }]);
    const [r, , b] = (await pixels(photo.bytes))(50, 100);
    expect(r! > 200 && b! < 60).toBe(true);
  });

  it('leaves alone what it should not or cannot make smaller', async () => {
    const good = png(2000, 100, [255, 0, 0, 255]);
    const huge = Buffer.from(good);
    huge.writeUInt32BE(MAX_PIXELS, 16);
    const gif = Buffer.alloc(40_000);
    const g = new GifWriter(gif, 64, 64, { palette: [0, 0xffffff], loop: 0 });
    for (const c of [0, 1]) g.addFrame(0, 0, 64, 64, Array<number>(64 * 64).fill(c));
    // An animated PNG has this chunk before its pixels.
    const apng = Buffer.concat([good.subarray(0, 33), Buffer.from([0, 0, 0, 8]), Buffer.from('acTL'), Buffer.alloc(12), good.subarray(33)]);
    // The decoder unpacks an interlaced one with no limit: a small file can take gigabytes.
    const interlaced = interlacedPng(1700, 200);
    // The last header counts for the decoder: a plain one in front must not hide it.
    const hidden = Buffer.concat([good.subarray(0, 33), interlaced.subarray(8)]);
    const hugeFrame = gifWithFrame(60_000, 60_000);
    const tiny = (await makeSmall(good))!.bytes;
    for (const bytes of [huge, gif.subarray(0, g.end()), apng, good.subarray(0, 500), interlaced, hidden, hugeFrame, Buffer.from('hello'), tiny]) expect(await smallPicture(bytes)).toBeUndefined();
    // Turned down before it is decoded: a header like this (no width, 32 components) takes the decoder 600 MB.
    const header = Buffer.alloc(8 + 32 * 3, 0x11);
    header.set([0, header.length, 8, 0xff, 0xff, 0, 0, 32]);
    expect(await makeSmall(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0]), header, Buffer.from([0xff, 0xd9])]))).toBeUndefined();
    // The decoder reads a JPEG that stores RGB as if it did not: the agent would see wrong colors.
    const photo = turnedJpeg(1);
    const adobe = Buffer.from([0xff, 0xee, 0, 14, ...Buffer.from('Adobe'), 0, 100, 0, 0, 0, 0, 0]);
    expect(await makeSmall(photo)).toBeDefined();
    expect(await makeSmall(Buffer.concat([photo.subarray(0, 2), adobe, photo.subarray(2)]))).toBeUndefined();
    // 12 bits for each color: the decoder reads 8.
    const deep = Buffer.from(photo);
    deep[deep.indexOf(Buffer.from([0xff, 0xc0])) + 4] = 12;
    expect(await makeSmall(deep)).toBeUndefined();
    configureSmallPictures(false);
    expect(await smallPicture(good)).toBeUndefined();
  });

  it('gives an agent a smaller copy of an attached picture and never touches the file', async () => {
    const bytes = png(2000, 100, [255, 0, 0, 255]);
    mkdirSync(attachmentsDir(), { recursive: true });
    const file = path.join(attachmentsDir(), 'a.png');
    writeFileSync(file, bytes);
    const copy = await pictureFileFor(file);
    expect(path.dirname(copy)).toBe(smallAttachmentsDir());
    expect(readFileSync(copy)).toEqual((await pictureFor(file)).data);
    expect(readFileSync(file)).toEqual(bytes);
    // A run on a local model.
    expect(await pictureFor(file, true)).toEqual({ data: bytes, mediaType: 'image/png' });
    expect(await pictureFileFor(file, true)).toBe(file);
  });

  it('tells Claude how the picture it reads maps to the original, not to what Claude Code already shrank', async () => {
    const read = (tool_response: unknown) => smallerRead({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response } as never, undefined, { signal: new AbortController().signal });
    const file = { base64: png(2000, 125, [255, 0, 0, 255]).toString('base64'), type: 'image/png', originalSize: 9, dimensions: { originalWidth: 2880, originalHeight: 180, displayWidth: 2000, displayHeight: 125 } };
    const out = (await read({ type: 'image', file })) as { hookSpecificOutput: { additionalContext: string; updatedToolOutput: { file: typeof file } } };
    expect(out.hookSpecificOutput.updatedToolOutput.file).toMatchObject({ type: 'image/webp', originalSize: 9, dimensions: { originalWidth: 2880, originalHeight: 180, displayWidth: 1568, displayHeight: 98 } });
    expect(Number(/by ([\d.]+)/.exec(out.hookSpecificOutput.additionalContext)![1])).toBeCloseTo(2880 / 1568, 3);
    expect(await read({ type: 'text', file: { content: 'hi' } })).toEqual({});
  });
});
