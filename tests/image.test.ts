import { crc32, deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { decodeImage, detectFormat, isImagePath, sanitizeSvg } from '../src/image/decode.js';

function png(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < img.data.length; i += 4) img.data.set(rgba, i);
  return PNG.sync.write(img);
}

function pngOf(...chunks: [type: string, data: Buffer][]): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, ...[...chunks, ['IEND', Buffer.alloc(0)] as const].map(([type, data]) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  })]);
}

/** A gray 8-bit PNG header. */
function header(w: number, h: number, interlaced: boolean): [string, Buffer] {
  return ['IHDR', Buffer.from([0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, 8, 0, 0, 0, interlaced ? 1 : 0])];
}

describe('image engine', () => {
  it('recognizes image files by name and by bytes', () => {
    expect(isImagePath('a/b/Photo.JPG')).toBe(true);
    expect(isImagePath('notes.md')).toBe(false);
    expect(detectFormat(png(1, 1, [0, 0, 0, 255]))).toBe('png');
    expect(detectFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    expect(detectFormat(Buffer.from('hello'))).toBeUndefined();
  });

  it('decodes PNG, JPEG and SVG to RGBA', () => {
    const p = decodeImage(png(3, 2, [255, 0, 0, 255]));
    expect([p.width, p.height, p.data[0], p.data[3]]).toEqual([3, 2, 255, 255]);

    const raw = { width: 4, height: 4, data: Buffer.alloc(64, 200) };
    const j = decodeImage(jpeg.encode(raw, 90).data);
    expect([j.width, j.height]).toEqual([4, 4]);

    const s = decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"><rect width="10" height="5" fill="#00ff00"/></svg>'));
    expect(s.width / s.height).toBeCloseTo(2);
    expect(s.data[1]).toBe(255);
  });
});

describe('untrusted images', () => {
  it('rejects a PNG that claims huge dimensions before inflating anything', () => {
    const tiny = png(1, 1, [0, 0, 0, 255]);
    tiny.writeUInt32BE(20000, 16);
    tiny.writeUInt32BE(20000, 20);
    const started = Date.now();
    expect(() => decodeImage(tiny)).toThrow(/too large/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('refuses a file that asks for more memory than its picture needs, before it is unpacked', () => {
    const pixels = deflateSync(Buffer.alloc(100));
    expect(() => decodeImage(pngOf(header(2, 2, true), ['IDAT', pixels]))).toThrow(/damaged/);
    expect(() => decodeImage(pngOf(header(1, 1, false), header(9, 10, false), ['IDAT', pixels]))).toThrow(/damaged/);

    const photo = jpeg.encode({ width: 8, height: 8, data: Buffer.alloc(256, 90) }, 90).data;
    const at = photo.indexOf(Buffer.from([0xff, 0xc0]));
    const frame = photo.subarray(at, at + 2 + photo.readUInt16BE(at + 2));
    expect(() => decodeImage(Buffer.concat([photo.subarray(0, at), frame, photo.subarray(at)]))).toThrow(/damaged/);
    // After the first scan, a second frame is never read as one.
    expect(() => decodeImage(Buffer.concat([photo.subarray(0, -2), frame, photo.subarray(-2)]))).toThrow(/unknown JPEG marker/);

    // A 5000×4000 frame on a 1×1 screen.
    const gif = Buffer.from('474946383961010001008000000000000000002c000000008813a00f0002022c01003b', 'hex');
    expect(() => decodeImage(gif)).toThrow(/too large/);
  });

  it('still shows an interlaced PNG, and a photo with a thumbnail and a second picture in its file', () => {
    // 2×2: the first pixel, the one on its right, then the row below, each after a filter byte.
    const rows = Buffer.from([0, 10, 0, 20, 0, 30, 40]);
    const small = decodeImage(pngOf(header(2, 2, true), ['IDAT', deflateSync(rows)]));
    expect([0, 4, 8, 12].map((i) => small.data[i])).toEqual([10, 20, 30, 40]);

    const photo = jpeg.encode({ width: 8, height: 8, data: Buffer.alloc(256, 90) }, 90).data;
    const exif = Buffer.concat([Buffer.from([0xff, 0xe1, (photo.length + 2) >> 8, (photo.length + 2) & 255]), photo]);
    const phone = Buffer.concat([photo.subarray(0, 2), exif, photo.subarray(2), photo]);
    expect(decodeImage(phone).data).toEqual(decodeImage(photo).data);
  });

  it('rasterizes even extreme SVG aspect ratios at a bounded size', () => {
    const started = Date.now();
    expect(() => decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="20000"><rect width="1" height="20000" fill="red"/></svg>'))).toThrow(/too thin/);
    const tall = decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="20000"><rect width="100" height="20000" fill="red"/></svg>'));
    expect(Math.max(tall.width, tall.height)).toBeLessThanOrEqual(800);
    // A backstop, the size above being the real check: unshrunk (800 × 160,000 px) takes far longer.
    // Loaded CI runners took 5.8 s for this (macOS, PR #273), so the budget is generous.
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('strips references to local files from SVGs, keeping #ids and data: URLs', () => {
    expect(sanitizeSvg('<image href="/etc/secret.png"/>')).toBe('<image href=""/>');
    expect(sanitizeSvg("<image xlink:href='file:///Users/me/a.png'/>")).toBe("<image xlink:href=''/>");
    expect(sanitizeSvg('<use href="#dot"/>')).toBe('<use href="#dot"/>');
    expect(sanitizeSvg('<image href="data:image/png;base64,AAAA"/>')).toBe('<image href="data:image/png;base64,AAAA"/>');
  });
});
