import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { placeFile, readNewest, saveNow, saveSoon, savedFile } from '../src/core/place-file.js';

describe('a save the thread does not wait for', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'save-soon-'));
    file = path.join(dir, 'new', 'state.json');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is read at once, and the last of many is the one on the disk', async () => {
    for (let i = 0; i <= 50; i++) saveSoon(file, () => `${i}`);
    expect(readNewest(file)).toBe('50');
    await savedFile(file);
    expect(readFileSync(file, 'utf8')).toBe('50');
    expect(readdirSync(path.dirname(file))).toEqual(['state.json']);
  });

  it('never lands on a newer one written on the thread meanwhile', async () => {
    for (let i = 0; i < 20; i++) {
      saveSoon(file, () => `old ${i}`);
      // At every moment of the older one's way.
      for (let turn = 0; turn < i; turn++) await new Promise((r) => setImmediate(r));
      if (i % 2) {
        saveSoon(file, () => `new ${i}`);
        saveNow(file);
      } else {
        const tmp = path.join(dir, 'tmp');
        writeFileSync(tmp, `new ${i}`);
        await savedFile(file);
        placeFile(tmp, file);
      }
      expect(readFileSync(file, 'utf8')).toBe(`new ${i}`);
      await new Promise((r) => setTimeout(r, 5));
      expect(readNewest(file)).toBe(`new ${i}`);
    }
  });

  it('says when a write failed, and tries it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // A file where its folder goes.
    writeFileSync(path.dirname(file), 'x');
    saveSoon(file, () => 'kept');
    await expect(savedFile(file)).rejects.toThrow();
    expect(readNewest(file)).toBe('kept');
    rmSync(path.dirname(file));
    await vi.advanceTimersByTimeAsync(5000);
    await savedFile(file);
    expect(readFileSync(file, 'utf8')).toBe('kept');
  });
});
