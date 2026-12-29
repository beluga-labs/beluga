import { AnimatePresence, motion } from 'motion/react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { Creature, coatStyle } from '../sentinel/bot/Creature.js';
import { Arrival } from '../sentinel/bot/Fall.js';
import { Splash } from '../sentinel/bot/Leap.js';
import { Petunias } from '../sentinel/bot/Petunias.js';
import { useDark } from '../lib/use-dark.js';
import type { Cue } from './guide.js';
import { SPRING } from './fx.js';
import type { Step } from './onboarding-model.js';
import { FALL_S, GUIDE, GUIDE_SIZE, HIT_S, guideOn, type Mate, POD, SEA_AT_S, SUNK, TASK_MATES, levelOf, scaleOf, spotOf } from './voyage-model.js';
import s from './voyage.module.css';

/**
 * What happens behind the onboarding, one story from start to end. We fall out of the sky with the
 * beluga and its bowl of petunias, the sea comes up, a splash, and the pod drops in after them. Then
 * the water sinks and the beluga leaps along from step to step, says a word, and gets a whale beside
 * it for every task. At the end the water is gone and they float in the wormhole (Drifters.tsx).
 * Transforms and opacity only; with Reduce Motion everyone is simply there.
 */

/** A dive takes this long (leap.module.css), and then it is gone. */
const DIVE_MS = 640;
const HOP_MS = 1_150;
/** From one step to the next. */
const LEAP_S = 1.05;

export function useWindowSize(): { readonly w: number; readonly h: number } {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = (): void => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return size;
}

/* ---------- the sky ---------- */

type Passing = readonly [x: number, y: number, size: number];
/** Where across (%), where along the way (0 to 1), how wide (px; 0: a line of wind). */
const FAR: readonly Passing[] = [[8, 0.02, 150], [78, 0.1, 190], [34, 0.2, 130], [92, 0.33, 170], [18, 0.42, 180], [62, 0.52, 140], [5, 0.65, 160], [84, 0.74, 190], [40, 0.86, 150], [70, 0.95, 170]];
const NEAR: readonly Passing[] = [[14, 0.03, 0], [88, 0.07, 380], [30, 0.12, 0], [70, 0.17, 0], [2, 0.24, 420], [58, 0.3, 0], [94, 0.36, 0], [22, 0.42, 0], [80, 0.48, 400], [44, 0.55, 0], [8, 0.62, 0], [66, 0.67, 0], [12, 0.74, 440], [90, 0.8, 0], [36, 0.86, 0], [74, 0.92, 0], [50, 0.09, 0], [6, 0.18, 0], [84, 0.27, 0], [38, 0.35, 0], [64, 0.44, 0], [26, 0.51, 0], [97, 0.58, 0], [52, 0.7, 0], [18, 0.83, 0], [60, 0.89, 0]];
/** Those that are there once we are down. */
const RESTS: readonly Passing[] = [[9, 0.14, 170], [88, 0.09, 200], [73, 0.2, 96], [26, 0.11, 84]];

const Clouds = ({ of }: { readonly of: readonly Passing[] }) => (
  <>
    {of.map(([x, y, size]) => {
      const style = { left: `${x}%`, top: `${y * 100}%` } as CSSProperties;
      return size ? (
        <svg key={`${x}-${y}`} className={s.cloud} style={style} width={size} viewBox="0 0 70 36">
          <path d="M13 34C2 34 0 21 11 19C10 7 25 3 32 11C39 2 56 5 56 18C70 18 70 34 58 34Z" />
        </svg>
      ) : (
        <i key={`${x}-${y}`} className={s.wind} style={{ ...style, height: 70 + ((x * 7) % 90) }} />
      );
    })}
  </>
);

function Sky({ falling }: { readonly falling: boolean }) {
  return (
    <>
      {falling ? (
        <>
          <motion.div className={s.far} initial={{ y: '30%' }} animate={{ y: '-100%' }} transition={{ duration: HIT_S, ease: 'linear' }}>
            <Clouds of={FAR} />
          </motion.div>
          <motion.div className={s.near} initial={{ y: '18%' }} animate={{ y: '-100%' }} transition={{ duration: HIT_S, ease: 'linear' }}>
            <Clouds of={NEAR} />
          </motion.div>
        </>
      ) : null}
      <motion.div className={s.rests} initial={falling ? { y: '105%' } : false} animate={{ y: 0 }} transition={{ duration: 0.7, delay: HIT_S - 0.5, ease: [0.2, 0.7, 0.3, 1] }}>
        <Clouds of={RESTS} />
      </motion.div>
    </>
  );
}

/* ---------- the sea: layers of cut paper, deeper toward the front ---------- */

const W = 2400;
/** An edge that is the same at its start, middle and end, so it drifts for ever by half its width. */
const edge = (high: number, waves: number, shift: number): string =>
  `M${Array.from({ length: 161 }, (_, i) => {
    const a = (i / 80) * 2 * Math.PI;
    return `${(i * W) / 160} ${(34 + high * (Math.sin(a * waves + shift) + 0.45 * Math.sin(a * (waves + 1) + 2 * shift))).toFixed(1)}`;
  }).join('L')}V900H0Z`;
const LAYERS: ReadonlyArray<{ readonly d: string; readonly top: number; readonly takes: number }> = [
  { d: edge(13, 2, 0.4), top: -44, takes: 74 },
  { d: edge(11, 3, 2.1), top: -26, takes: -58 },
  { d: edge(11, 2, 4.2), top: -10, takes: 66 },
  { d: edge(10, 3, 1.2), top: 14, takes: -50 },
  { d: edge(9, 2, 3.3), top: 44, takes: 62 },
];
/** Whoever is in the water is behind this many of them. */
const BEHIND = 3;

function Water({ part, level, falling }: { readonly part: 'back' | 'front'; readonly level: number; readonly falling: boolean }) {
  return (
    <motion.div className={s.sea} initial={falling ? { y: 160 } : false} animate={{ y: -level }} transition={falling ? { type: 'spring', stiffness: 190, damping: 17, delay: SEA_AT_S } : { type: 'spring', stiffness: 90, damping: 18 }}>
      {LAYERS.map((l, i) =>
        i < BEHIND === (part === 'back') ? (
          <svg key={l.top} className={s.layer} data-layer={i} style={{ top: l.top - 34, animationDuration: `${Math.abs(l.takes)}s`, animationDirection: l.takes < 0 ? 'reverse' : 'normal' }} viewBox={`0 0 ${W} 900`} preserveAspectRatio="none">
            <path d={l.d} />
          </svg>
        ) : null,
      )}
    </motion.div>
  );
}

/* ---------- the splash of the one that fell from the sky ---------- */

/** A crown of water, cut from the same paper: tongues of it, the highest in the middle. */
const CROWN = 'M10 120C16 100 16 82 6 62C24 70 36 84 42 100C50 74 50 50 40 26C62 40 74 62 80 88C92 60 100 34 104 2C122 30 130 58 134 88C144 66 158 46 182 34C172 56 170 78 176 100C184 86 196 74 214 68C204 86 202 102 208 120Z';

function Crown({ part, k }: { readonly part: 'back' | 'front'; readonly k: number }) {
  const size = (part === 'back' ? 470 : 380) * k;
  return (
    <motion.svg className={s.crown} data-part={part} width={size} height={size * 0.62} style={{ marginLeft: -size / 2 }} viewBox="0 -20 220 140" preserveAspectRatio="none" initial={{ scaleY: 0, scaleX: 0.55 }} animate={{ scaleY: [0, part === 'back' ? 1 : 0.62, 0], scaleX: [0.55, 1, 1.25] }} transition={{ duration: part === 'back' ? 0.82 : 0.68, delay: HIT_S + 0.02, times: [0, 0.38, 1], ease: ['easeOut', 'easeIn'] }}>
      <path d={CROWN} />
    </motion.svg>
  );
}

/* ---------- who is in it ---------- */

/** A click, or something to cheer about: up out of the water and in again. */
function Hop({ n, onClick, children }: { readonly n: number; readonly onClick?: () => void; readonly children: ReactNode }) {
  const [up, setUp] = useState(0);
  const was = useRef(0);
  useEffect(() => {
    const more = n > was.current;
    was.current = n;
    if (!more) return;
    setUp(n);
    const t = setTimeout(() => setUp(0), HOP_MS);
    return () => clearTimeout(t);
  }, [n]);
  return (
    <button type="button" tabIndex={-1} className={s.hopper} onClick={onClick}>
      {up ? (
        <span key={up} className={s.hopSplash}>
          <Splash when="up" />
          <Splash when="down" />
        </span>
      ) : null}
      <span className={s.hop} data-up={up || undefined}>
        {children}
      </span>
    </button>
  );
}

/** Those there now, and for a moment those that just left (they dive). */
function useStaying(now: readonly Mate[]): ReadonlyArray<{ readonly mate: Mate; readonly leaving: boolean }> {
  const [seen, setSeen] = useState<readonly Mate[]>(now);
  const ids = now.map((m) => m.id).join();
  useEffect(() => {
    setSeen((was) => [...was.filter((m) => !now.some((x) => x.id === m.id)), ...now]);
    const t = setTimeout(() => setSeen(now), DIVE_MS);
    return () => clearTimeout(t);
  }, [ids]);
  const all = [...seen, ...now.filter((m) => !seen.some((x) => x.id === m.id))];
  return all.map((mate) => ({ mate, leaving: !now.some((x) => x.id === mate.id) }));
}

function PodMate({ mate, leaving, k, cheers }: { readonly mate: Mate; readonly leaving: boolean; readonly k: number; readonly cheers: number }) {
  const dark = useDark();
  const [hops, setHops] = useState(0);
  const size = Math.round(mate.size * k);
  return (
    <div className={s.mate} style={{ ...coatStyle(mate.who.tint, dark), left: `${mate.x * 100}%`, bottom: -Math.round(size * SUNK), marginLeft: -size / 2, '--sky-high': '-90vh', '--dip': `${Math.round(size * 0.16)}px`, '--big': size / 110 } as CSSProperties}>
      <Arrival again leaving={leaving}>
        <Hop n={hops + cheers} onClick={() => setHops((n) => n + 1)}>
          <Creature bot={mate.who} mood="happy" size={size} />
        </Hop>
      </Arrival>
    </div>
  );
}

/** Everyone but the guide: the pod on the welcome, then one for each task that runs. */
function useMates(step: Step, tasks: number, falling: boolean, still: boolean): readonly Mate[] {
  const [down, setDown] = useState(still ? POD.length : 0);
  useEffect(() => {
    if (still || step !== 'hello') return setDown(still ? POD.length : 0);
    const first = falling ? HIT_S * 1000 + 520 : 350;
    const timers = POD.map((_, i) => setTimeout(() => setDown(i + 1), first + i * 260));
    return () => timers.forEach(clearTimeout);
  }, [step, still]);
  return step === 'hello' ? POD.slice(0, down) : step === 'how' ? TASK_MATES.slice(0, tasks) : [];
}

/** Its way from one step to the next is a leap; the first time it falls out of the sky. */
function Guide({ step, falling, k, cue, w, h }: { readonly step: Step; readonly falling: boolean; readonly k: number; readonly cue: Cue; readonly w: number; readonly h: number }) {
  const dark = useDark();
  const spot = spotOf(step, w, h);
  const [hops, setHops] = useState(0);
  const [down, setDown] = useState(!falling);
  useEffect(() => {
    if (down) return;
    const t = setTimeout(() => setDown(true), HIT_S * 1000);
    return () => clearTimeout(t);
  }, []);
  // Something to cheer about: not what was already so as the step came up.
  const last = useRef({ step, cheer: cue.cheer });
  useEffect(() => {
    const was = last.current;
    last.current = { step, cheer: cue.cheer };
    if (was.step === step && was.cheer !== undefined && cue.cheer !== undefined && was.cheer !== cue.cheer) setHops((n) => n + 1);
  }, [step, cue.cheer]);
  // A leap only when the step changes, never for a window that is resized.
  const [at, setAt] = useState(step);
  const [leaps, setLeaps] = useState(false);
  if (at !== step) {
    setAt(step);
    setLeaps(true);
  }
  useEffect(() => {
    if (!leaps) return;
    const t = setTimeout(() => setLeaps(false), LEAP_S * 1000 + 100);
    return () => clearTimeout(t);
  }, [leaps, step]);
  const first = falling && !leaps;
  const mid = -h * 0.5;
  const y = first ? [-(h + 260), mid, mid - 26, mid + 14, spot.y + 62 * k, spot.y - 16 * k, spot.y] : leaps ? [null, Math.min(spot.y, -levelOf('how', h)) - 170 * k, spot.y + 26 * k, spot.y - 8 * k, spot.y] : spot.y;
  const rotate = first ? [-22, 13, -11, 8, 19, -8, 0] : leaps ? [null, -8, 24, -6, 0] : 0;
  const times = first ? [0, 0.22, 0.46, 0.68, 0.84, 0.93, 1] : [0, 0.4, 0.72, 0.87, 1];
  const ease = first ? (['easeOut', 'easeInOut', 'easeInOut', 'easeIn', 'easeOut', 'easeInOut'] as const) : (['easeOut', 'easeIn', 'easeOut', 'easeInOut'] as const);
  const move = first || leaps ? { duration: first ? FALL_S : LEAP_S, times, ease: [...ease] } : { duration: 0.2 };
  return (
    <>
      {/* The splash stays where it lands. */}
      {first || leaps ? (
        <div key={step} className={s.landing} style={{ ...coatStyle(GUIDE.tint, dark), left: spot.x, bottom: -spot.y, '--hits': `${first ? HIT_S + 0.04 : 0.7}s`, '--big': first ? 3.6 * k : 1.7 * k } as CSSProperties}>
          <Splash when="land" />
          {first ? (
            <span style={{ '--hits': `${HIT_S + 0.13}s`, '--big': 2.1 * k } as CSSProperties}>
              <Splash when="land" />
            </span>
          ) : null}
        </div>
      ) : null}
      <motion.div className={s.guide} style={{ width: GUIDE_SIZE, marginLeft: -GUIDE_SIZE / 2 }} initial={{ x: spot.x }} animate={{ x: spot.x }} transition={{ duration: first ? FALL_S : leaps ? 0.95 : 0.2, ease: [0.3, 0.1, 0.4, 1] }}>
        <motion.div className={s.turns} style={{ transformOrigin: `50% calc(100% - ${Math.round(GUIDE_SIZE * 0.32 * spot.scale)}px)` }} initial={first ? { y: -(h + 260), rotate: -22 } : false} animate={{ y, rotate }} transition={move}>
          <motion.div className={s.sized} initial={{ scale: spot.scale }} animate={{ scale: spot.scale }} transition={{ duration: leaps ? 0.95 : 0.2, ease: [0.3, 0.1, 0.4, 1] }}>
          <div className={s.floats} style={coatStyle(GUIDE.tint, dark)}>
            <Hop n={hops} onClick={() => setHops((n) => n + 1)}>
              <Creature bot={guideOn(step)} className={s.hat} mood={down ? 'happy' : 'working'} size={GUIDE_SIZE} />
            </Hop>
          </div>
          </motion.div>
        </motion.div>
      </motion.div>
      <AnimatePresence mode="wait">
        {cue.says && step !== 'hello' && step !== 'ready' ? (
          <motion.div key={`${step}-${cue.says}`} className={s.says} style={{ left: spot.x, bottom: -spot.y + Math.round(GUIDE_SIZE * 0.72 * spot.scale) + 10 }} initial={{ opacity: 0, y: 8, scale: 0.9, x: '-50%' }} animate={{ opacity: 1, y: 0, scale: 1, x: '-50%' }} exit={{ opacity: 0, scale: 0.95, x: '-50%', transition: { duration: 0.12 } }} transition={{ ...SPRING, delay: 0.25 }}>
            {cue.says}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}

/** The bowl of petunias falls beside it. What it thinks of that is on it. */
function Bowl({ step, falling, k, w, h }: { readonly step: Step; readonly falling: boolean; readonly k: number; readonly w: number; readonly h: number }) {
  const dark = useDark();
  const size = Math.round(112 * k);
  const x = Math.round(w * 0.5 + 214 * k);
  const rest = -(levelOf('hello', h) - size * 0.34);
  const mid = -h * 0.62;
  const [down, setDown] = useState(!falling);
  const [again, setAgain] = useState(false);
  useEffect(() => {
    if (down) return;
    const t = setTimeout(() => setDown(true), HIT_S * 1000 + 140);
    return () => clearTimeout(t);
  }, []);
  return (
    <AnimatePresence>
      {step === 'hello' ? (
        <motion.div key="bowl" className={s.bowl} style={{ ...coatStyle(GUIDE.tint, dark), left: x, marginLeft: -size / 2 }} exit={{ y: 220, opacity: 0, transition: { duration: 0.45, ease: 'easeIn' } }}>
          <motion.div
            initial={falling ? { y: -(h + 200), rotate: 24 } : false}
            animate={{ y: falling ? [-(h + 200), mid, mid + 34, mid - 12, rest + 34 * k, rest - 10 * k, rest] : rest, rotate: falling ? [24, -18, 20, -14, 10, -5, 0] : 0 }}
            transition={{ duration: FALL_S, delay: falling ? 0.13 : 0, times: [0, 0.22, 0.46, 0.68, 0.84, 0.93, 1], ease: ['easeOut', 'easeInOut', 'easeInOut', 'easeIn', 'easeOut', 'easeInOut'] }}
          >
            {again ? <span className={s.thinks}>Oh no, not again.</span> : null}
            <button type="button" tabIndex={-1} className={s.floats} onPointerEnter={() => down && setAgain(true)} onPointerLeave={() => setAgain(false)}>
              <Petunias size={size} does={down ? 'floats' : 'falls'} />
            </button>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function Voyage({ step, cue, falling: fromTheSky, still }: { readonly step: Step; readonly cue: Cue; /** The welcome's first time: out of the sky. */ readonly falling: boolean; readonly still: boolean }) {
  const { w, h } = useWindowSize();
  // Once only: a window resized after it doesn't bring them down again.
  const [landed, setLanded] = useState(!fromTheSky);
  useEffect(() => {
    if (landed) return;
    const t = setTimeout(() => setLanded(true), FALL_S * 1000 + 300);
    return () => clearTimeout(t);
  }, []);
  const falling = fromTheSky && !landed;
  const k = scaleOf(w, h);
  const level = levelOf(still && step === 'ready' ? 'share' : step, h);
  const mates = useStaying(useMates(step, cue.tasks ?? 0, falling, still));
  // The one whose task was merged leaps.
  const merged = step === 'how' && typeof cue.cheer === 'number' ? cue.cheer : 0;
  const swell = { type: 'spring', stiffness: 90, damping: 18 } as const;
  return (
    <div className={s.voyage} data-gone={step === 'ready' || undefined} data-still={still || undefined} aria-hidden="true">
      <Sky falling={falling} />
      <Water part="back" level={level} falling={falling} />
      <motion.div className={s.pod} initial={false} animate={{ y: -level }} transition={swell}>
        {mates.map(({ mate, leaving }) => (
          <PodMate key={mate.id} mate={mate} leaving={leaving} k={k} cheers={mate.id === 'task-0' ? merged : 0} />
        ))}
      </motion.div>
      {falling ? (
        <div className={s.crowns} style={{ bottom: level }}>
          <Crown part="back" k={k} />
        </div>
      ) : null}
      <Bowl step={step} falling={falling} k={k} w={w} h={h} />
      <Guide step={step} falling={falling} k={k} cue={cue} w={w} h={h} />
      {falling ? (
        <div className={s.crowns} style={{ bottom: level - 14 }}>
          <Crown part="front" k={k} />
        </div>
      ) : null}
      <Water part="front" level={level} falling={falling} />
    </div>
  );
}
