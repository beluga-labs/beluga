import type { Bot } from '@beluga/core/sentinel/model.js';
import type { Step } from './onboarding-model.js';

/** The voyage behind the onboarding (Voyage.tsx): who is in it, where they float, and when things happen. Pure. */

export type Who = Pick<Bot, 'species' | 'tint' | 'wears'>;

/** Your guide, on every step. From the step where you pick an accent on, it wears a hat in it (voyage.module.css). */
export const GUIDE: Who = { species: 'beluga', tint: 'mist' };
const GUIDE_IN_HAT: Who = { ...GUIDE, wears: 'beanie' };
export const guideOn = (step: Step): Who => (step === 'hello' || step === 'how' || step === 'yourAgents' ? GUIDE : GUIDE_IN_HAT);

/** The entrance, in seconds: we fall, the sea comes up, and the splash. */
export const FALL_S = 2.7;
export const HIT_S = 2.12;
export const SEA_AT_S = 1.72;

export interface Mate {
  readonly id: string;
  readonly who: Who;
  /** Its middle, across the window (0 to 1), and its width in px in a window of 1280 by 800. */
  readonly x: number;
  readonly size: number;
}

/** They drop in after the splash, one after the other. */
export const POD: readonly Mate[] = [
  { id: 'humpback', who: { species: 'humpback', tint: 'steel', wears: 'headphones' }, x: 0.13, size: 176 },
  { id: 'orca', who: { species: 'orca', tint: 'coal', wears: 'hardhat' }, x: 0.895, size: 164 },
  { id: 'calf', who: { species: 'calf', tint: 'butter', wears: 'propeller' }, x: 0.29, size: 104 },
  { id: 'river', who: { species: 'river', tint: 'rose', wears: 'glasses' }, x: 0.76, size: 118 },
];

/** One for each task of How it works: it falls in as its task starts (scenes/FirstTask.tsx shows the same faces). */
export const TASK_MATES: readonly Mate[] = [
  { id: 'task-0', who: POD[2]!.who, x: 0.42, size: 84 },
  { id: 'task-1', who: POD[1]!.who, x: 0.6, size: 98 },
  { id: 'task-2', who: POD[3]!.who, x: 0.76, size: 88 },
];

/** Where the guide floats on each step: it swims along as you go on. */
const PLACE: Readonly<Record<Step, number>> = { hello: 0.5, how: 0.2, yourAgents: 0.15, look: 0.5, asks: 0.82, reach: 0.15, access: 0.84, share: 0.89, ready: 0.5 };

const between = (least: number, x: number, most: number): number => Math.min(most, Math.max(least, x));

/** Everything in the picture is this much larger or smaller than in a window of 1280 by 800. */
export const scaleOf = (w: number, h: number): number => between(0.6, Math.min(w / 1280, h / 800), 1.35);

/** How high the water stands, in px from the window's foot. */
export const levelOf = (step: Step, h: number): number => (step === 'hello' ? Math.round(h * 0.235) : step === 'ready' ? -220 : 104);

export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/** The guide's drawing is this wide, then scaled. */
export const GUIDE_SIZE = 300;
/** How much of a whale's width lies under the water's edge. */
export const SUNK = 0.25;

/** Where the guide is: its middle, and its foot (px, down from the window's foot). */
export function spotOf(step: Step, w: number, h: number): Spot {
  const scale = scaleOf(w, h) * (step === 'hello' ? 1 : 0.46);
  return { x: Math.round(PLACE[step] * w), y: -Math.round(levelOf(step, h) - SUNK * GUIDE_SIZE * scale), scale };
}
