import { describe, expect, it } from 'vitest';
import { NO_ARRANGEMENT, type TileKey, chatWidthIn, mainOf, place, resizedSpot, spotAt } from '../packages/mac/src/call/arrange.js';

const me: TileKey = 'cam:me';
const bob: TileKey = 'cam:bob';
const area = { w: 1000, h: 600 };

describe('a call’s pictures', () => {
  it('your pick is the big one while it is there, your own camera too; else the shared screen', () => {
    expect(mainOf([bob, me, 'screen'], me, me, false)).toBe(me);
    expect(mainOf([bob, 'screen'], me, me, false)).toBe('screen');
    expect(mainOf([bob, me, 'screen'], null, me, false)).toBeUndefined();
    expect(mainOf([bob, me], undefined, me, true)).toBe(bob);
  });

  it('a picture you moved stays where it was put, and inside the area at any size', () => {
    const size = { w: 200, h: 112.5 };
    const spots = { [me]: spotAt(area, size, 300, 200) };
    const at = place([me, 'screen'], 'screen', { ...NO_ARRANGEMENT, spots }, area).get(me)!;
    expect([Math.round(at.x), Math.round(at.y), Math.round(at.w)]).toEqual([300, 200, 200]);
    for (const a of [{ w: 400, h: 300 }, { w: 2000, h: 1200, bottom: 90 }]) {
      const r = place([me, 'screen'], 'screen', { ...NO_ARRANGEMENT, spots: { [me]: spotAt(area, size, 5000, 5000) } }, a).get(me)!;
      expect(r.x + r.w).toBeLessThanOrEqual(a.w);
      expect(r.y + r.h).toBeLessThanOrEqual(a.h - (a.bottom ?? 0));
    }
  });

  it('resizing keeps the top left corner, until there is no room left', () => {
    const from = place([me, 'screen'], 'screen', { ...NO_ARRANGEMENT, spots: { [me]: { x: 0.2, y: 0.2, w: 200 } } }, area).get(me)!;
    const big = place([me, 'screen'], 'screen', { ...NO_ARRANGEMENT, spots: { [me]: resizedSpot(area, from, 400) } }, area).get(me)!;
    expect([Math.round(big.x), Math.round(big.y), Math.round(big.w)]).toEqual([Math.round(from.x), Math.round(from.y), 400]);
  });

  it('the grid never overlaps or leaves the area, and the chat keeps usable room', () => {
    for (let n = 2; n <= 9; n++) {
      const keys = Array.from({ length: n }, (_, i): TileKey => `cam:${i}`);
      const all = [...place(keys, undefined, NO_ARRANGEMENT, area).values()];
      all.forEach((a, i) => {
        expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= area.w && a.y + a.h <= area.h).toBe(true);
        for (const b of all.slice(i + 1)) expect(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01).toBe(true);
      });
    }
    expect(chatWidthIn(5000, 1200)).toBe(840);
    expect(chatWidthIn(10, 1200)).toBe(280);
  });
});
