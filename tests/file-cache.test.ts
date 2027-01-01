import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { FileCache } from '../src/core/file-cache.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'file-cache-'));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('reads a file again only once it changed, and never trusts one written just now', () => {
  const file = path.join(dir, 'a.env');
  writeFileSync(file, 'A=1');
  let reads = 0;
  let ahead = 0;
  const cache = new FileCache<number>(10, () => Date.now() + ahead);
  const ask = (): number => cache.of(file, () => ++reads);
  // Just written: another write in the same tick would look the same.
  expect([ask(), ask()]).toEqual([1, 2]);
  ahead = 60_000;
  expect([ask(), ask()]).toEqual([3, 3]);
  // The same size, another time.
  utimesSync(file, new Date(), new Date(Date.now() - 5_000));
  expect(ask()).toBe(4);
  rmSync(file);
  expect(ask).toThrow();
});
