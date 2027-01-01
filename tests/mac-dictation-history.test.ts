import { expect, it } from 'vitest';
import { type Dictated, findDictated, foundIn, historyOf, keepDaysOf, lineOf, MOST_CHARS, MOST_ENTRIES, stillKept } from '../packages/mac/src/lib/dictation-history-model.js';

const DAY = 86_400_000;
const NOW = 100 * DAY;
const said = (id: string, daysAgo: number, text = id): Dictated => ({ id, text, at: NOW - daysAgo * DAY });
const ids = (list: readonly Dictated[]): string[] => list.map((e) => e.id);

it('keeps past dictations as long as you chose, and no more than there is room for', () => {
  const all = [said('now', 0), said('day', 1), said('week', 6.9), said('old', 95)];
  expect(ids(stillKept(all, 1, NOW))).toEqual(['now']);
  expect(ids(stillKept(all, 7, NOW))).toEqual(['now', 'day', 'week']);
  expect(ids(stillKept(all, 0, NOW))).toEqual(['now', 'day', 'week', 'old']);
  expect(stillKept(Array.from({ length: MOST_ENTRIES + 5 }, (_, i) => said(`${i}`, 0)), 0, NOW)).toHaveLength(MOST_ENTRIES);
  // The newest stays however long it is.
  expect(ids(stillKept([said('long', 0, 'x'.repeat(MOST_CHARS + 1)), said('next', 0)], 0, NOW))).toEqual(['long']);
});

it('reads a saved list newest first, without what isn’t an entry', () => {
  expect(ids(historyOf(JSON.stringify([said('a', 2), { id: 'b' }, null, said('c', 1)])))).toEqual(['c', 'a']);
  expect(historyOf('{nope')).toEqual([]);
  // A setting that makes no sense never keeps them forever.
  expect([0, 30, '0', undefined, null].map(keepDaysOf)).toEqual([0, 30, 7, 7, 7]);
});

it('finds what you said, and a row begins near it', () => {
  const far = said('far', 0, 'The login page clears both fields, so please look at the reset link (again?)');
  expect(ids(findDictated([far, said('no', 0, 'Reset it')], 'LINK reset'))).toEqual(['far']);
  // Signs are signs, not a pattern.
  expect(ids(findDictated([far], '(again?)'))).toEqual(['far']);
  // Turkish has an i with and one without a dot, in both sizes.
  expect(ids(findDictated([said('tr', 0, 'ISPARTA’yı ve İzmir’i ekle')], 'ısparta izmir'))).toEqual(['tr']);
  const line = lineOf(far.text, 'reset');
  expect(line.startsWith('…')).toBe(true);
  expect(foundIn(line, 'reset').map(([a, b]) => line.slice(a, b))).toEqual(['reset']);
  expect(lineOf('Open a pull request', 'pull')).toBe('Open a pull request');
});
