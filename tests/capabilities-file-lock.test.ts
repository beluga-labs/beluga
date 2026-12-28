import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withLock, withLockNow } from '../src/capabilities/adapters/file-lock.js';

const at = (): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'lock-')), 'x.lock');

describe('a lock two Belugas share', () => {
  it('lets one in at a time, also when many come, and leaves nothing behind', async () => {
    const file = at();
    let inside = 0;
    const most: number[] = [];
    await Promise.all(Array.from({ length: 8 }, () => withLock(file, 20_000, async () => {
      most.push(++inside);
      await new Promise((r) => setImmediate(r));
      inside--;
    })));
    expect(most).toEqual(Array(8).fill(1));
    expect(readdirSync(path.dirname(file))).toEqual([]);
  });

  it('is given up when its holder’s process is gone, or nobody kept it fresh', () => {
    const file = at();
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    writeFileSync(file, `${gone} left`);
    expect(withLockNow(file, 0, () => 'mine')).toBe('mine');
    writeFileSync(file, `${process.pid} old`);
    expect(() => withLockNow(file, 0, () => 'mine')).toThrow('busy');
    utimesSync(file, new Date(0), new Date(0));
    expect(withLockNow(file, 0, () => 'mine')).toBe('mine');
    expect(existsSync(file)).toBe(false);
  });

  it('is free again after work that failed', async () => {
    const file = at();
    await expect(withLock(file, 0, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
    expect(await withLock(file, 0, async () => 1)).toBe(1);
  });
});
