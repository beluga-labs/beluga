import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checksShown, loadChecksFolds, readChecksFolds, resetChecksFolds, saveChecksFold, withChecksFold } from '../packages/mac/src/lib/pr-checks-fold.js';

const KEY = 'beluga.prChecksFold.v1';

/** A worktree's PR checks list remembers being opened or closed (packages/mac/src/lib/pr-checks-fold.ts). */
describe('PR checks fold', () => {
  it('opens by itself while checks run or fail, until a choice is made', () => {
    expect(checksShown(undefined, 'pending')).toBe(true);
    expect(checksShown(undefined, 'failing')).toBe(true);
    expect(checksShown(undefined, 'passing')).toBe(false);
    expect(checksShown({ open: false, checks: 'pending' }, 'pending')).toBe(false);
    expect(checksShown({ open: true, checks: 'passing' }, 'passing')).toBe(true);
  });

  it('lets the checks moving on open the list again', () => {
    expect(checksShown({ open: false, checks: 'pending' }, 'failing')).toBe(true);
    expect(checksShown({ open: true, checks: 'pending' }, 'passing')).toBe(false);
  });

  it('reads back only a map of choices', () => {
    expect(readChecksFolds('{"w1":{"open":false,"checks":"pending"},"w2":{"open":"no"},"":{"open":true,"checks":"x"}}')).toEqual({ w1: { open: false, checks: 'pending' } });
    expect(readChecksFolds('["w1"]')).toEqual({});
    expect(readChecksFolds('not json')).toEqual({});
    expect(readChecksFolds(null)).toEqual({});
  });

  it('keeps the newest choices past the cap, without changing the old map', () => {
    const before = { a: { open: true, checks: 'pending' } };
    const after = withChecksFold(before, 'b', { open: false, checks: 'pending' });
    expect(before).toEqual({ a: { open: true, checks: 'pending' } });
    expect(Object.keys(withChecksFold(after, 'a', { open: false, checks: 'failing' }))).toEqual(['b', 'a']);
    let many = {};
    for (let i = 0; i < 310; i += 1) many = withChecksFold(many, `w${i}`, { open: false, checks: 'pending' });
    expect(Object.keys(many)).toHaveLength(300);
    expect(Object.keys(many)[0]).toBe('w10');
  });

  describe('across visits', () => {
    const map = new Map<string, string>();
    beforeEach(() => {
      map.clear();
      resetChecksFolds();
      vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('remembers a closed list for its worktree only', () => {
      saveChecksFold('w1', { open: false, checks: 'pending' });
      resetChecksFolds();
      const folds = loadChecksFolds();
      expect(checksShown(folds.w1, 'pending')).toBe(false);
      expect(checksShown(folds.w2, 'pending')).toBe(true);
      expect(JSON.parse(map.get(KEY)!)).toEqual({ w1: { open: false, checks: 'pending' } });
    });
  });
});
