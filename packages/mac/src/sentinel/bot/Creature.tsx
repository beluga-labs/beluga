import { memo, useEffect, useId, useRef } from 'react';
import { CONTOUR, CREATURE_BOX, EYE, type Mood, PARTS, type Paint, type Palette, type PartName, RIGS, SKIN, type Shape, faceOf, paletteOf } from '@beluga/shared/creature.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { useDark } from '../../lib/use-dark.js';
import { lifeOf } from './life.js';
import s from './creature.module.css';

/**
 * A sentinel's character (shared/creature.ts), alive: it breathes and swims while it works, sleeps
 * when it's paused, and else holds still but for a blink or a flick of its tail now and then
 * (life.ts gives those out, one animal at a time, only to ones on screen in the window you look at).
 * Point at it and it looks at you. Still with reduced motion.
 */
export interface CreatureProps {
  readonly bot: Pick<Bot, 'species' | 'tint'>;
  readonly mood?: Mood;
  /** Its width in px. */
  readonly size: number;
  /** Said to a screen reader; none: it stands beside its name. */
  readonly label?: string;
  /** It never moves by itself (a small mark in a list). */
  readonly still?: boolean;
  readonly className?: string;
}

const { x, y, w, h } = CREATURE_BOX;

const paintOf = (p: Palette, k: Paint | undefined): string => (k ? p[k] : 'none');
const drawn = (p: Palette, shape: Shape, i: number) => <path key={i} d={shape.d} fill={paintOf(p, shape.fill)} {...(shape.stroke ? { stroke: p[shape.stroke], strokeWidth: shape.width, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const } : {})} />;

/** The class that moves a part, turning around its own point. */
const PART_CLASS: Readonly<Partial<Record<PartName, string>>> = { tail: s.tail!, farFlipper: s.far!, nearFlipper: s.near! };

export const Creature = memo(function Creature({ bot, mood = 'idle', size, label, still, className }: CreatureProps) {
  const clip = useId();
  const dark = useDark();
  const root = useRef<SVGSVGElement>(null);
  const rig = RIGS[bot.species];
  const p = paletteOf(bot.species, bot.tint, dark);
  const face = faceOf(bot.species, mood);
  // Now and then: a blink, a flick. Never for one that is asleep, that swims already, or that is a small mark.
  const quiet = still || mood === 'asleep' || mood === 'working';
  useEffect(() => (quiet || !root.current ? undefined : lifeOf(root.current)), [quiet]);

  const part = (name: PartName) => {
    const it = rig.parts[name];
    if (!it) return null;
    const body = it.shapes.map((shape, i) => drawn(p, shape, i));
    return (
      <g key={name} className={PART_CLASS[name]} style={{ transformOrigin: `${it.pivot[0]}px ${it.pivot[1]}px` }} {...(name === 'inside' ? { clipPath: `url(#${clip})` } : {})}>
        {body}
      </g>
    );
  };
  const contour = (name: PartName) => {
    const it = rig.parts[name];
    if (!it) return null;
    return (
      <g key={`${name}-line`} className={PART_CLASS[name]} style={{ transformOrigin: `${it.pivot[0]}px ${it.pivot[1]}px` }}>
        {it.shapes.map((shape, i) => (
          <path key={i} d={shape.d} fill="none" stroke={p.line} strokeWidth={CONTOUR * 2} strokeLinejoin="round" />
        ))}
      </g>
    );
  };
  const skin = PARTS.filter((k) => SKIN.has(k));

  return (
    <svg
      ref={root}
      className={[s.creature, className].filter(Boolean).join(' ')}
      width={size}
      height={(size * h) / w}
      viewBox={`${x} ${y} ${w} ${h}`}
      data-mood={mood}
      data-still={still || undefined}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <defs>
        <clipPath id={clip}>
          <path d={rig.outline} />
        </clipPath>
      </defs>
      <g className={s.body}>
        {part('farFlipper')}
        {skin.map(contour)}
        {PARTS.filter((k) => k !== 'farFlipper' && k !== 'nearFlipper').map(part)}
        {face.blush ? <ellipse cx={rig.eyes.near[0] - 5} cy={rig.eyes.near[1] + 7} rx={3.6} ry={2.2} fill={p.cheek} opacity={0.75} /> : null}
        {face.open ? (
          <path className={s.mouth} d={face.mouth} fill={p.mouth} stroke={p.line} strokeWidth={1.6} strokeLinejoin="round" />
        ) : (
          <path d={face.mouth} fill="none" stroke={p.line} strokeWidth={2.1} strokeLinecap="round" />
        )}
        <g className={s.eyes} data-eyes>
          <EyeOf at={rig.eyes.near} near look={face.eyes} p={p} />
          <EyeOf at={rig.eyes.far} look={face.eyes} p={p} />
        </g>
        {part('nearFlipper')}
      </g>
      {mood === 'asleep' && !still && size >= 48 ? (
        <g className={s.sleep} fill="none" stroke={p.line} strokeWidth={1.8}>
          <circle cx={rig.blow[0] + 14} cy={rig.blow[1] + 2} r={2.6} />
          <circle cx={rig.blow[0] + 20} cy={rig.blow[1] - 6} r={3.8} />
        </g>
      ) : null}
    </svg>
  );
});

function EyeOf({ at: [cx, cy], near, look, p }: { at: readonly [number, number]; near?: boolean; look: ReturnType<typeof faceOf>['eyes']; p: Palette }) {
  // The far one is seen a little from the side.
  const rx = EYE.rx * (near ? 1 : 0.8);
  const ry = EYE.ry * (near ? 1 : 0.95);
  if (look === 'closed' || look === 'smiling') {
    const dip = look === 'closed' ? 3 : -4;
    return <path d={`M${cx - rx * 1.25} ${cy - dip * 0.3}Q${cx} ${cy + dip} ${cx + rx * 1.25} ${cy - dip * 0.3}`} fill="none" stroke={p.ink} strokeWidth={2} strokeLinecap="round" />;
  }
  const k = look === 'wide' ? 1.22 : 1;
  return (
    <>
      <ellipse className={s.eye} style={{ transformOrigin: `${cx}px ${cy}px` }} cx={cx} cy={cy} rx={rx * k} ry={ry * k} fill={p.ink} />
      {look === 'low' ? <path d={`M${cx - 4} ${cy - 5.2 + (near ? 2 : -1.4)}L${cx + 4} ${cy - 5.2 + (near ? -1.4 : 2)}`} stroke={p.line} strokeWidth={2} strokeLinecap="round" /> : null}
    </>
  );
}
