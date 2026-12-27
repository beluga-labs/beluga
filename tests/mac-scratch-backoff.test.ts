import { describe, expect, it } from 'vitest';
import { ScratchLooks } from '../packages/mac/src/layout/panel/scratch-looks.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function setUp() {
  const beats: Array<{ tick: () => void; ms: number }> = [];
  const looks = new ScratchLooks<string>({
    signature: (v) => v,
    canLook: () => true,
    repeat: (tick, ms) => {
      const beat = { tick, ms };
      beats.push(beat);
      return () => void beats.splice(beats.indexOf(beat), 1);
    },
  });
  return { looks, beats };
}

/** One beat: returns true when the folder was asked on it. */
async function beatAsked(beats: Array<{ tick: () => void }>, ask: () => number): Promise<boolean> {
  const before = ask();
  beats[0]!.tick();
  await settle();
  return ask() > before;
}

describe('a quiet scratch folder is looked at less often', () => {
  it('skips more beats while the listing stays the same, up to a cap', async () => {
    const { looks, beats } = setUp();
    let asked = 0;
    const ask = (): Promise<string> => {
      asked++;
      return Promise.resolve('same');
    };
    looks.watch('a', ask, 1200, () => undefined);
    await settle();

    const askedOn: number[] = [];
    for (let beat = 1; beat <= 20; beat++) {
      if (await beatAsked(beats, () => asked)) askedOn.push(beat);
    }
    // Beats 1 to 3 look at once. After each later look the skips grow: 1, 3 and 7 beats. Then the
    // cap of 8 skipped beats applies, so the looks land on beats 5, 9 and 17.
    expect(askedOn).toEqual([1, 2, 3, 5, 9, 17]);
  });

  it('goes back to the full beat when the listing changes', async () => {
    const { looks, beats } = setUp();
    let asked = 0;
    let value = 'same';
    const ask = (): Promise<string> => {
      asked++;
      return Promise.resolve(value);
    };
    let told = 0;
    looks.watch('a', ask, 1200, () => told++);
    await settle();
    for (let beat = 1; beat <= 17; beat++) await beatAsked(beats, () => asked);

    // The folder changed. The next look is on beat 26, after the 8 skipped beats. Then the looks
    // come at the full beat again for a few beats, and slow down once the listing is quiet.
    value = 'changed';
    const askedOn: number[] = [];
    for (let beat = 18; beat <= 30; beat++) {
      if (await beatAsked(beats, () => asked)) askedOn.push(beat);
    }
    expect(askedOn).toEqual([26, 27, 28, 29]);
    expect(told).toBe(2);
  });

  it('looks at once when a screen starts watching again', async () => {
    const { looks, beats } = setUp();
    let asked = 0;
    const ask = (): Promise<string> => {
      asked++;
      return Promise.resolve('same');
    };
    looks.watch('a', ask, 1200, () => undefined);
    await settle();
    for (let beat = 1; beat <= 17; beat++) await beatAsked(beats, () => asked);

    const before = asked;
    looks.watch('a', ask, 1200, () => undefined);
    expect(asked).toBe(before + 1);
  });
});
