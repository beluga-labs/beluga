import { describe, expect, it } from 'vitest';
import { duration, fullSeconds, pickCopy } from '../src/shared/copy-choice.js';
import type { RepoWeight } from '../src/shared/worktree-copy.js';

/** BLG-1051: Automatic makes an instant copy only when a full one costs something you'd notice. */

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const weight = (w: Partial<RepoWeight> = {}): RepoWeight => ({ trackedFiles: 2_000, trackedBytes: 80 * MB, freeBytes: 400 * GB, canClone: true, ...w });

describe('pickCopy', () => {
  it('gives an ordinary project a full copy, as always', () => {
    const c = pickCopy('auto', 'default', weight());
    expect(c.use).toBe('full');
    expect(c.why).toMatch(/^Full copy: 80 MB in 2,000 files is quick to check out/);
  });

  it('is not about 1 GB: a 3 GB project of normal files still checks out quickly', () => {
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 3 * GB, trackedFiles: 20_000 })).use).toBe('full');
  });

  it('copies instantly when a full copy takes a minute or more, whatever the project is', () => {
    const big = pickCopy('auto', 'default', weight({ trackedBytes: 14 * GB, trackedFiles: 210_000 }));
    expect(big.use).toBe('instant');
    expect(big.why).toMatch(/^Instant copy: this project is 14 GB in 210,000 files, a full copy takes about \d+ min/);
    // Lots of small files count as much as big ones (a monorepo).
    expect(pickCopy('auto', 'default', weight({ trackedBytes: 900 * MB, trackedFiles: 300_000 })).use).toBe('instant');
  });

  it('copies instantly when a full copy would eat into the space left', () => {
    const tight = pickCopy('auto', 'default', weight({ trackedBytes: 2 * GB, trackedFiles: 5_000, freeBytes: 15 * GB }));
    expect(tight.use).toBe('instant');
    expect(tight.why).toContain('it would use 2.0 GB of the 15 GB free');
    // A small project never counts as too big for the disk.
    expect(pickCopy('auto', 'default', weight({ freeBytes: 5 * GB })).use).toBe('full');
  });

  it('copies instantly when the main folder holds a lot that git ignores', () => {
    const c = pickCopy('auto', 'default', weight({ ignoredBytes: 30 * GB }));
    expect(c.use).toBe('instant');
    expect(c.why).toContain('30 GB that git ignores (caches, builds, data) would have to be made again');
  });

  it('goes by what the last full copy really took, once there was one', () => {
    expect(pickCopy('auto', 'default', weight({ fullSeconds: 95 })).use).toBe('instant');
    expect(fullSeconds(weight({ trackedBytes: 20 * GB, fullSeconds: 12 }))).toBe(12);
  });

  it('says why a heavy project still gets full copies where clones are impossible', () => {
    const c = pickCopy('auto', 'default', weight({ trackedBytes: 14 * GB, trackedFiles: 210_000, canClone: false, cantClone: 'Windows can’t make instant copies yet' }));
    expect(c.use).toBe('full');
    expect(c.why).toMatch(/^Full copy, although a full copy takes .*: Windows can’t make instant copies yet\.$/);
  });

  it('does what you chose, and says when Instant copy can’t be done here', () => {
    expect(pickCopy('full', 'yours', weight({ trackedBytes: 14 * GB })).use).toBe('full');
    expect(pickCopy('instant', 'beluga.json', weight()).use).toBe('instant');
    const no = pickCopy('instant', 'yours', weight({ canClone: false, cantClone: 'the project is on another disk than Beluga’s worktrees' }));
    expect(no.use).toBe('full');
    expect(no.why).toBe('Full copies for now: the project is on another disk than Beluga’s worktrees.');
  });

  it('says whether a full copy fits in the space that is free', () => {
    expect(pickCopy('full', 'yours', weight({ trackedBytes: 10 * GB, freeBytes: 11 * GB })).fullFits).toBe(false);
    expect(pickCopy('full', 'yours', weight()).fullFits).toBe(true);
  });

  it('makes full copies until the project is measured', () => {
    expect(pickCopy('auto', 'default', undefined)).toMatchObject({ use: 'full', instantPossible: false });
  });
});

describe('duration', () => {
  it('reads like a person would say it', () => {
    expect(duration(3)).toBe('a few seconds');
    expect(duration(44)).toBe('about 40 s');
    expect(duration(250)).toBe('about 4 min');
    expect(duration(5400)).toBe('about 1.5 h');
  });
});
