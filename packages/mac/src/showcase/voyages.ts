import type { Cue } from '../onboarding/guide.js';
import type { Step } from '../onboarding/onboarding-model.js';

/**
 * The sea behind each README scene is the onboarding's (Voyage.tsx). Here is which of its places the
 * beluga floats in, how many whales are with it, and what it says as the scene plays. Pure.
 */
export interface Aboard {
  /** The step whose place on the water it takes (voyage-model.ts, PLACE). `how` is the one with a whale for each task. */
  readonly step: Step;
  /** From when (ms) it has which cue, round and round every `period` ms. */
  readonly period: number;
  readonly cues: ReadonlyArray<readonly [at: number, cue: Cue]>;
}

export const VOYAGES: Readonly<Record<string, Aboard>> = {
  // Nine beats of 1.5 s: the three lanes of one repository after another.
  parallel: {
    step: 'how',
    period: 13_500,
    cues: [
      [0, { says: 'All at once.', tasks: 3, cheer: 0 }],
      [4500, { says: 'Across every repository.', tasks: 3, cheer: 1 }],
      [9000, { says: 'All at once.', tasks: 3, cheer: 2 }],
    ],
  },
  scratch: {
    step: 'yourAgents',
    period: 8200,
    cues: [
      [0, { says: 'On it.', cheer: 0 }],
      [2200, { says: 'Look, already!', cheer: 1 }],
    ],
  },
  tables: {
    step: 'share',
    period: 15_000,
    cues: [
      [0, { says: 'Just ask.', cheer: 0 }],
      [5000, { says: 'It’s all yours.', cheer: 1 }],
    ],
  },
  friends: {
    step: 'look',
    period: 11_400,
    cues: [
      [0, { cheer: 0 }],
      [1300, { says: 'Ada has it. I’ll ask.', cheer: 0 }],
      [5100, { says: 'She said yes!', cheer: 1 }],
      [9000, { says: 'And back to work.', cheer: 1 }],
    ],
  },
  together: {
    step: 'yourAgents',
    period: 9700,
    cues: [
      [0, { says: 'Two heads…', cheer: 0 }],
      [4200, { says: 'Hello, Ada!', cheer: 1 }],
    ],
  },
  machines: {
    step: 'look',
    period: 10_300,
    cues: [
      [0, { says: 'Pick a computer.', cheer: 0 }],
      [4100, { says: 'Off it goes.', cheer: 1 }],
      [6700, { says: 'Close the lid. It keeps going.', cheer: 1 }],
    ],
  },
  earnings: { step: 'asks', period: 5400, cues: [[0, { says: 'Ka-ching.', cheer: 0 }]] },
};
