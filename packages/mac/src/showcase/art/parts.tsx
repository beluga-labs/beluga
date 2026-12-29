import type { ReactNode } from 'react';
import type { Mood } from '@beluga/shared/creature.js';
import { Creature } from '../../sentinel/bot/Creature.js';
import type { Who } from '../../onboarding/voyage-model.js';
import { surface } from './time.js';

/** What the README's pictures are drawn with. */
export const INK = '#17323c';
export const LINE = '#2f7d8b';
export const SOFT = '#5d7780';
export const GREEN = '#1f8a4c';
export const BLUE = '#1a73e8';
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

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

interface WordsProps {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly children: ReactNode;
  readonly bold?: boolean;
  readonly mono?: boolean;
  readonly fill?: string;
  readonly at?: 'start' | 'middle' | 'end';
  readonly opacity?: number;
}

export const Words = ({ x, y, size, children, bold, mono, fill = INK, at = 'start', opacity = 1 }: WordsProps) => (
  <text x={x} y={y} fontSize={size} fontWeight={bold ? 650 : 500} fill={fill} textAnchor={at} opacity={opacity} style={{ fontFamily: mono ? MONO : undefined, letterSpacing: mono ? 0 : '-0.012em' }}>
    {children}
  </text>
);

export const Tick = ({ x, y, size = 16, colour = GREEN }: { readonly x: number; readonly y: number; readonly size?: number; readonly colour?: string }) => <path d={`M${x} ${y}l${size * 0.3} ${size * 0.32}l${size * 0.58} ${-size * 0.66}`} fill="none" stroke={colour} strokeWidth={size * 0.17} strokeLinecap="round" strokeLinejoin="round" />;

/** A card that comes up from its own foot. */
export function Card({ x, y, w, h, shown, dark, children }: { readonly x: number; readonly y: number; readonly w: number; readonly h: number; /** 0 to 1, or a little past. */ readonly shown: number; readonly dark?: boolean; readonly children: ReactNode }) {
  if (shown <= 0.001) return null;
  return (
    <g transform={`translate(${x} ${y + (1 - shown) * 14}) scale(${0.9 + 0.1 * shown})`} opacity={Math.min(1, shown * 1.4)}>
      <rect x={0} y={4} width={w} height={h} rx={15} fill="#17323c" opacity={0.1} />
      <rect width={w} height={h} rx={15} fill={dark ? '#22303a' : '#ffffff'} stroke={dark ? '#3c4d59' : '#d8e3e6'} strokeWidth={1.2} />
      {children}
    </g>
  );
}
