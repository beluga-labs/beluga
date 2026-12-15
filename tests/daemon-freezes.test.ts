import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { XZ_LEVEL, lowPriority } from '../src/workspaces/archive-git.js';
import { STAT_BATCH, mapLimited } from '../src/workspaces/disk.js';

/** BLG-1322: what froze the daemon for 10–40 s, kept off its thread. */
describe('daemon freezes (BLG-1322)', () => {
  it('env files are listed, copied and compared without a blocking call', () => {
    const src = readFileSync(path.join(import.meta.dirname, '..', 'src', 'workspaces', 'env.ts'), 'utf8');
    expect(src).not.toMatch(/\b\w+Sync\(/);
    expect(src).not.toMatch(/from 'node:fs';/);
  });

  it('a disk walk has at most a batch of stat calls open at once, answers in order', async () => {
    let open = 0;
    let most = 0;
    const items = Array.from({ length: 200 }, (_, i) => i);
    const out = await mapLimited(items, async (i) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 0));
      open -= 1;
      return i * 2;
    });
    expect(most).toBe(STAT_BATCH);
    expect(out).toEqual(items.map((i) => i * 2));
    expect(await mapLimited([], async () => 1)).toEqual([]);
  });

  it('packs with xz’s fastest level, tar at the lowest CPU priority (none on Windows)', () => {
    expect(XZ_LEVEL).toBe(1);
    expect(lowPriority('tar', ['-c'], 'win32')).toEqual(['tar', ['-c']]);
    const [cmd, args] = lowPriority('tar', ['-c'], 'darwin');
    if (cmd === 'tar') expect(args).toEqual(['-c']);
    else expect(args).toEqual(['-n', '19', 'tar', '-c']);
  });
});
