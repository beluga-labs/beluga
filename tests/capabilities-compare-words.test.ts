import { describe, expect, it } from 'vitest';
import { barParts, leftWords, meaningWords, methodOf, nameOf, placeOf } from '../packages/mac/src/dialogs/comparison-words.js';

/** What Settings says of the search comparison (BLG-14). */

describe('the bar', () => {
  it('says how many calls and days there are and how many it needs, and never rounds up to it', () => {
    const parts = barParts({ bar: { calls: 61, days: 3, top5: 0.898, met: false } });
    expect(parts.map((p) => p.words)).toEqual(['61 of 100 calls', '3 of 7 days', '89% found in the first 5, 90% needed']);
    expect(parts.every((p) => p.share < 1)).toBe(true);
    expect(barParts({ bar: { calls: 1_200, days: 9, top5: 0.95, met: true } }).map((p) => p.share)).toEqual([1, 1, 1]);
  });
});

describe('the words', () => {
  it('names a capability and its server', () => {
    expect(nameOf('mcp:linear/list_issues')).toEqual({ name: 'list_issues', of: 'linear' });
    expect(nameOf('skill:pr_review')).toEqual({ name: 'pr_review', of: 'skill' });
    expect([placeOf({ rank: 0, candidates: 286 }), placeOf({ rank: 88, candidates: 286 })]).toEqual(['Not found', '88 of 286']);
  });

  it('names the picked model, without its server', () => {
    expect(methodOf('decision', { decision: { choices: [], picked: 'llama/d3-lite' } }).name).toBe('Local model: d3-lite');
  });

  it('says how far the download is, and what works without it', () => {
    expect(meaningWords({ meaning: { state: 'preparing', progress: { done: 40e6, total: 138.7e6 } } })).toBe('Downloading the search files: 40 of 139 MB. Words are compared meanwhile.');
    expect(meaningWords({ meaning: { state: 'failed', error: 'no disk' } })).toContain('no disk');
    expect(meaningWords({ meaning: { state: 'ready' } })).toBeUndefined();
  });

  it('counts the calls that can’t be compared, by server', () => {
    expect(leftWords({ left: [] })).toBeUndefined();
    expect(leftWords({ left: [{ server: 'ratel', calls: 75 }, { server: 'skill', calls: 1 }] })).toContain('76 calls can’t be compared, as Beluga doesn’t reach the tool: ratel 75, skills 1.');
  });
});
