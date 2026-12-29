import { Petunias } from '../../sentinel/bot/Petunias.js';
import type { Who } from '../../onboarding/voyage-model.js';
import { INK, Water, Whale } from './parts.js';
import { sway } from './time.js';

/** The top of the README: the name, and the pod under it, only floating. */
const POD: ReadonlyArray<{ readonly who: Who; readonly x: number; readonly size: number }> = [
  { who: { species: 'humpback', tint: 'steel', wears: 'headphones' }, x: 92, size: 118 },
  { who: { species: 'calf', tint: 'butter', wears: 'propeller' }, x: 206, size: 72 },
  { who: { species: 'river', tint: 'rose', wears: 'glasses' }, x: 690, size: 86 },
  { who: { species: 'orca', tint: 'coal', wears: 'hardhat' }, x: 800, size: 112 },
];
const SEA = 190;

export function Header({ t }: { readonly t: number }) {
  return (
    <>
      <defs>
        <linearGradient id="morning" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#cfe6ee" />
          <stop offset="1" stopColor="#fdf0dc" />
        </linearGradient>
      </defs>
      <rect width={880} height={250} fill="url(#morning)" />
      {[[70, 44, 1], [760, 34, 1.25], [212, 26, 0.7]].map(([x, y, k], i) => (
        <path key={i} transform={`translate(${x! + 9 * sway(t, 1, i * 0.33)} ${y}) scale(${k})`} d="M13 34C2 34 0 21 11 19C10 7 25 3 32 11C39 2 56 5 56 18C70 18 70 34 58 34Z" fill="#ffffff" opacity={0.85} />
      ))}
      <text x={440} y={112} textAnchor="middle" fontSize={104} fontWeight={760} fill={INK} style={{ letterSpacing: '-0.045em' }}>
        Beluga
      </text>
      <Water t={t} from={0} to={880} level={SEA - 13} foot={250} fill="#bfe0e6" line="#8fc3cd" high={5} long={340} />
      {POD.map(({ who, x, size }, i) => (
        <Whale key={x} who={who} x={x} y={SEA + 3 * sway(t, 2, i * 0.27)} size={size} turn={3 * sway(t, 1, i * 0.4)} mood="happy" />
      ))}
      <Whale who={{ species: 'beluga', tint: 'mist' }} x={430} y={SEA + 3 * sway(t, 2, 0.6)} size={132} turn={2.4 * sway(t, 1, 0.2)} mood="happy" />
      <g transform={`translate(${548} ${SEA - 40 + 3 * sway(t, 2, 0.1)}) rotate(${5 * sway(t, 1, 0.7)} 24 40)`}>
        <Petunias size={50} does="floats" />
      </g>
      <Water t={t} from={0} to={880} level={SEA + 5} foot={250} fill="#94cbd5" high={4} long={260} />
    </>
  );
}
