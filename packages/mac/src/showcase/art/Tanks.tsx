import type { Who } from '../../onboarding/voyage-model.js';
import { GREEN, INK, LINE, SOFT, Tick, Water, Whale, Words } from './parts.js';
import { between, clamp, during, mix, pop, sway, TAU } from './time.js';

/**
 * Many tasks at once: each has a tank of its own, so nobody swims in another's water. The water
 * rises as the work gets done; once it is ready it runs into the one basin under them all, `main`.
 */
const TASKS: ReadonlyArray<{ readonly name: string; readonly who: Who; readonly water: string }> = [
  { name: 'fix-sign-in', who: { species: 'orca', tint: 'coal', wears: 'hardhat' }, water: '#bfe3e6' },
  { name: 'dark-mode', who: { species: 'calf', tint: 'butter', wears: 'propeller' }, water: '#c9ddf3' },
  { name: 'faster-search', who: { species: 'river', tint: 'rose', wears: 'goggles' }, water: '#cfe8d8' },
  { name: 'new-pricing', who: { species: 'humpback', tint: 'steel', wears: 'headphones' }, water: '#d9d8f1' },
];
const WIDE = 182;
const TOP = 74;
const FOOT = 300;
const BASIN = 372;
/** A round of one tank: it fills, waits full, and runs out. */
const FULL = 0.62;
const OUT = 0.82;

function Tank({ i, t }: { readonly i: number; readonly t: number }) {
  const { name, who, water } = TASKS[i]!;
  const p = (t + [0.52, 0.08, 0.3, 0.74][i]!) % 1;
  const fill = p < OUT ? between(p, 0, FULL) : 1 - between(p, OUT, 0.98);
  const level = mix(FOOT - 58, TOP + 60, fill);
  const x = 44 + i * (WIDE + 21.3);
  const mid = x + WIDE / 2;
  const ready = p >= FULL && p < OUT;
  const runs = during(p, OUT, 0.99, 0.02);
  const joy = ready ? Math.sin(Math.PI * clamp((p - FULL) / 0.07)) * 16 : 0;
  const pill = p >= OUT ? 'Merged' : ready ? 'Ready to merge' : 'Working';
  return (
    <g>
      <Words x={mid} y={48} size={17} bold mono at="middle">
        {name}
      </Words>
      <clipPath id={`tank-${i}`}>
        <rect x={x + 3} y={TOP - 60} width={WIDE - 6} height={FOOT - TOP + 57} rx={17} />
      </clipPath>
      <rect x={x} y={TOP} width={WIDE} height={FOOT - TOP} rx={20} fill="#ffffff" opacity={0.55} />
      <g clipPath={`url(#tank-${i})`}>
        <Whale who={who} x={mid + 5 * sway(t, 1, i * 0.27)} y={level - joy + 3 * sway(t, 3, i * 0.3)} size={112} turn={4 * sway(t, 2, i * 0.4) - joy * 0.5} mood={ready || p > OUT ? 'happy' : 'idle'} />
        <Water t={t} from={x} to={x + WIDE} level={level} foot={FOOT} fill={water} high={2.6} long={WIDE * 0.8} opacity={0.86} />
        {[0, 1, 2, 3].map((b) => {
          const up = (t * 3 + b * 0.27 + i * 0.13) % 1;
          const from = FOOT - 8;
          const y = mix(from, level + 10, up);
          return p < FULL ? <circle key={b} cx={mid - 52 + b * 34 + 4 * Math.sin(TAU * (up * 2 + b * 0.3))} cy={y} r={2.4 + b * 0.7} fill="#ffffff" opacity={0.75 * Math.sin(Math.PI * up)} /> : null;
        })}
      </g>
      {/* The tap: it runs into main. */}
      <rect x={mid - 15} y={FOOT - 1} width={30} height={13} rx={4} fill="#dfe9ea" stroke={LINE} strokeWidth={2} />
      {runs > 0 ? <path d={`M${mid - 7 * runs} ${FOOT + 12}L${mid - 5 * runs} ${BASIN + 6}H${mid + 5 * runs}L${mid + 7 * runs} ${FOOT + 12}Z`} fill={water} stroke={LINE} strokeWidth={1.4} /> : null}
      <rect x={x} y={TOP} width={WIDE} height={FOOT - TOP} rx={20} fill="none" stroke={LINE} strokeWidth={2.6} />
      <path d={`M${x + 15} ${TOP + 24}V${TOP + 92}`} stroke="#ffffff" strokeWidth={5} strokeLinecap="round" opacity={0.85} />
      <g transform={`translate(${mid} ${FOOT - 25}) scale(${ready ? 0.94 + 0.06 * pop(clamp((p - FULL) / 0.05)) : 1})`}>
        <rect x={-70} y={-15} width={140} height={30} rx={15} fill={pill === 'Working' ? '#ffffff' : pill === 'Merged' ? '#ffffff' : GREEN} opacity={pill === 'Ready to merge' ? 1 : 0.92} />
        {pill === 'Working' ? null : <Tick x={pill === 'Merged' ? -40 : -61} y={0} size={13} colour={pill === 'Merged' ? GREEN : '#ffffff'} />}
        <Words x={pill === 'Working' ? 0 : 9} y={5} size={14} bold at="middle" fill={pill === 'Working' ? SOFT : pill === 'Merged' ? GREEN : '#ffffff'}>
          {pill}
        </Words>
      </g>
    </g>
  );
}

export function Tanks({ t }: { readonly t: number }) {
  return (
    <>
      <rect width={880} height={440} fill="#fbf2e2" />
      <rect y={FOOT + 4} width={880} height={140} fill="#f4e5cb" />
      {TASKS.map((x, i) => (
        <Tank key={x.name} i={i} t={t} />
      ))}
      <Water t={t} from={0} to={880} level={BASIN} foot={440} fill="#9fd0d6" high={3.4} long={220} />
      <Words x={440} y={419} size={19} bold mono at="middle" fill={INK}>
        main
      </Words>
    </>
  );
}

