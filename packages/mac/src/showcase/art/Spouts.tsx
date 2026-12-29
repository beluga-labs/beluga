import type { Who } from '../../onboarding/voyage-model.js';
import { Card, INK, LINE, Water, Whale, Words } from './parts.js';
import { between, mix, pop, sway, TAU } from './time.js';

/** Ask for a chart: seven whales come up in a row and blow, and what they blow is the chart. */
const DAYS: ReadonlyArray<{ readonly day: string; readonly orders: number; readonly who: Who }> = [
  { day: 'Mon', orders: 31, who: { species: 'orca', tint: 'coal' } },
  { day: 'Tue', orders: 38, who: { species: 'river', tint: 'rose' } },
  { day: 'Wed', orders: 34, who: { species: 'calf', tint: 'butter' } },
  { day: 'Thu', orders: 47, who: { species: 'bottlenose', tint: 'lagoon' } },
  { day: 'Fri', orders: 52, who: { species: 'humpback', tint: 'steel' } },
  { day: 'Sat', orders: 71, who: { species: 'beluga', tint: 'mist' } },
  { day: 'Sun', orders: 39, who: { species: 'sperm', tint: 'clay' } },
];
const SEA = 356;
const FOOT = SEA - 40;
const PER = 2.85;

function Spout({ x, high, t, i, best }: { readonly x: number; readonly high: number; readonly t: number; readonly i: number; readonly best: boolean }) {
  if (high < 4) return null;
  const top = FOOT - high;
  const wob = (k: number): number => 2.2 * Math.sin(TAU * (t * 9 + k + i * 0.17));
  // A jet that widens as it goes up, and curls over on both sides at the top.
  const curl = Math.min(1, high / 60);
  const w = 15;
  const out = 31 * curl;
  const side = (s: 1 | -1): string => `${x + s * w} ${top + 30 * curl} C${x + s * w} ${top + 17 * curl} ${x + s * (w + 5)} ${top + 14 * curl} ${x + s * (out - 5)} ${top + (22 + wob(0.3)) * curl}`;
  const [fill, edge] = best ? ['#f3a65a', '#b56a22'] : ['#8fd0da', LINE];
  return (
    <g>
      <path d={`M${x - 5} ${FOOT + 15}L${side(-1)}C${x - out - 6} ${top + (24 + wob(0.6)) * curl} ${x - out - 3} ${top + 6 * curl} ${x - 13} ${top + wob(0.1)}Q${x} ${top - 6 * curl} ${x + 13} ${top + wob(0.8)}C${x + out + 3} ${top + 6 * curl} ${x + out + 6} ${top + (24 + wob(0.4)) * curl} ${x + out - 5} ${top + (22 + wob(0.3)) * curl}C${x + w + 5} ${top + 14 * curl} ${x + w} ${top + 17 * curl} ${x + w} ${top + 30 * curl}L${x + 5} ${FOOT + 15}Z`} fill={fill} stroke={edge} strokeWidth={2.2} strokeLinejoin="round" />
      <path d={`M${x - 3} ${FOOT - 8}L${x - 6} ${top + 26}M${x + 4} ${FOOT - 16}L${x + 6} ${top + 34}`} stroke="#ffffff" strokeWidth={2.6} strokeLinecap="round" opacity={high > 70 ? 0.7 : 0} strokeDasharray="16 12" strokeDashoffset={t * 28 * 12} />
      {[0, 1, 2, 3].map((d) => {
        const k = (t * 6 + d * 0.25 + i * 0.1) % 1;
        const to = d % 2 ? 1 : -1;
        return <circle key={d} cx={x + to * (out - 2 + 9 * k)} cy={top + 26 + 40 * k * k} r={3.2 * (1 - k * 0.5)} fill={fill} stroke={edge} strokeWidth={1} opacity={1 - k} />;
      })}
    </g>
  );
}

export function Spouts({ t }: { readonly t: number }) {
  const card = pop(between(t, 0.01, 0.07)) * (1 - between(t, 0.94, 0.985));
  return (
    <>
      <rect width={880} height={440} fill="#e6f4f3" />
      {[0, 1, 2].map((i) => (
        <path key={i} d={`M60 ${FOOT - 55 - i * 70}H820`} stroke="#c3dfe0" strokeWidth={1.6} strokeDasharray="2 9" strokeLinecap="round" />
      ))}
      {DAYS.map(({ day, orders, who }, i) => {
        const x = 98 + i * 114;
        const up = pop(between(t, 0.13 + i * 0.028, 0.3 + i * 0.028)) * (1 - between(t, 0.86 + i * 0.01, 0.92 + i * 0.01));
        const high = orders * PER * up;
        const best = day === 'Sat';
        return (
          <g key={day}>
            <Spout x={x} high={high} t={t} i={i} best={best} />
            <Whale who={who} x={x - 6} y={SEA + mix(9, 0, up) + 2.4 * sway(t, 3, i * 0.23)} size={96} turn={2.5 * sway(t, 2, i * 0.31)} mood={up > 0.6 ? 'happy' : 'idle'} />
            {high > 40 ? (
              <Words x={x} y={FOOT - high - 15} size={best ? 24 : 19} bold at="middle" fill={best ? '#a85a14' : INK} opacity={Math.min(1, up)}>
                {Math.round(orders * Math.min(1, up))}
              </Words>
            ) : null}
          </g>
        );
      })}
      <Water t={t} from={0} to={880} level={SEA} foot={440} fill="#8dcbd3" high={3.6} long={220} opacity={0.93} />
      {DAYS.map(({ day }, i) => (
        <Words key={day} x={98 + i * 114} y={412} size={17} bold at="middle">
          {day}
        </Words>
      ))}
      <Card x={44} y={34} w={318} h={52} shown={card}>
        <Words x={20} y={33} size={18} bold>
          Chart the orders of last week
        </Words>
      </Card>
    </>
  );
}
