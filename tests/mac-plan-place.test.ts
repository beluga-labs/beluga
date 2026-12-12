import { describe, expect, it } from 'vitest';
import { placeOf, readPlaces, withPlace } from '../packages/mac/src/plans/plan-place.js';

describe('how a plan was last chosen to be seen (its page or its whole conversation)', () => {
  it('opens on the page by default, in the conversation once chosen, and back', () => {
    expect(placeOf([], 'p1')).toBe('plan');
    const left = withPlace([], 'p1', 'chat');
    expect(placeOf(left, 'p1')).toBe('chat');
    expect(placeOf(withPlace(left, 'p1', 'plan'), 'p1')).toBe('plan');
    expect(withPlace(left, 'p1', 'chat')).toEqual(['p1']);
  });

  it('reads only plan ids from what was saved', () => {
    expect(readPlaces(['p1', 3, null, 'p2'])).toEqual(['p1', 'p2']);
    expect(readPlaces({})).toEqual([]);
  });
});
