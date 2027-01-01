import type { Mood } from '@beluga/shared/creature.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import type { Who } from '../../onboarding/voyage-model.js';
import { surface } from './time.js';

/** What the README's header is drawn with. */
export const INK = '#17323c';
export const LINE = '#2f7d8b';

interface WhaleProps {
  readonly who: Who;
  /** Its middle, and where the water stands on it. */
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly turn?: number;
  readonly mood?: Mood;
  /** It looks to the left. */
  readonly left?: boolean;
}

export function Whale({ who, x, y, size, turn = 0, mood = 'idle', left }: WhaleProps) {
  const high = size * 0.78;
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${left ? -1 : 1} 1) translate(${-size / 2} ${-high * 0.72})`}>
      <Creature bot={who} size={size} mood={mood} still />
    </g>
  );
}

interface WaterProps {
  readonly t: number;
  readonly from: number;
  readonly to: number;
  readonly level: number;
  readonly foot: number;
  readonly fill: string;
  readonly line?: string;
  readonly high?: number;
  readonly long?: number;
  readonly opacity?: number;
}

export function Water({ t, from, to, level, foot, fill, line = LINE, high = 4, long, opacity = 1 }: WaterProps) {
  const top = surface(from, to, level, t, high, long);
  return (
    <>
      <path d={`${top}L${to} ${foot}L${from} ${foot}Z`} fill={fill} opacity={opacity} />
      <path d={top} fill="none" stroke={line} strokeWidth={2.2} strokeLinecap="round" />
    </>
  );
}
