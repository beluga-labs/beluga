import type { Who } from '../../onboarding/voyage-model.js';
import { BLUE, Card, GREEN, INK, LINE, SOFT, Tick, Water, Whale, Words } from './parts.js';
import { between, clamp, during, mix, pop, sway } from './time.js';

/** A friend's agent: a telephone of two tins and a string. The question goes over, your friend says Allow, the answer comes back. */
const YOU: Who = { species: 'beluga', tint: 'mist' };
const FRIEND: Who = { species: 'narwhal', tint: 'lilac' };
const SEA = 330;
const LEFT = { x: 262, y: SEA - 50 };
const RIGHT = { x: 618, y: SEA - 50 };

/** Where the string is, `k` of the way over. It shakes while words are on it. */
function onString(k: number, t: number, shakes: number): { readonly x: number; readonly y: number } {
  const sag = 24 * 4 * k * (1 - k);
  return { x: mix(LEFT.x, RIGHT.x, k), y: LEFT.y + sag + shakes * 4 * Math.sin(k * 34 - t * 2 * Math.PI * 24) * Math.sin(Math.PI * k) };
}

const Tin = ({ x, y, turn }: { readonly x: number; readonly y: number; readonly turn: number }) => (
  <g transform={`translate(${x} ${y}) rotate(${turn})`}>
    <rect x={-17} y={-15} width={32} height={30} rx={4} fill="#f2c879" stroke="#8a6a33" strokeWidth={2} />
    <path d="M-9 -15V15M7 -15V15" stroke="#8a6a33" strokeWidth={1.4} opacity={0.55} />
  </g>
);

export function Phone({ t }: { readonly t: number }) {
  const over = clamp((t - 0.13) / 0.13);
  const back = clamp((t - 0.63) / 0.13);
  const goes = during(t, 0.12, 0.27, 0.015);
  const comes = during(t, 0.62, 0.77, 0.015);
  const at = onString(goes ? over : 1 - back, t, goes + comes);
  const asks = pop(between(t, 0.02, 0.07)) * (1 - between(t, 0.74, 0.78));
  const wants = pop(between(t, 0.27, 0.32)) * (1 - between(t, 0.6, 0.64));
  const allowed = t > 0.46 && t < 0.7;
  const answer = pop(between(t, 0.77, 0.82)) * (1 - between(t, 0.965, 0.995));
  const press = during(t, 0.44, 0.49, 0.02);
  const works = during(t, 0.48, 0.63, 0.02);
  const line = Array.from({ length: 61 }, (_, i) => onString(i / 60, t, goes + comes));
  const bobs = (shift: number): number => 4 * sway(t, 3, shift);
  return (
    <>
      <defs>
        <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d9dcf3" />
          <stop offset="1" stopColor="#fbe5da" />
        </linearGradient>
      </defs>
      <rect width={880} height={440} fill="url(#dusk)" />
      <Whale who={YOU} x={166} y={SEA + bobs(0)} size={176} turn={2 * sway(t, 2)} mood={answer > 0.5 ? 'happy' : 'idle'} />
      <Whale who={FRIEND} x={714} y={SEA + bobs(0.4)} size={176} turn={2 * sway(t, 2, 0.3)} mood={allowed ? 'happy' : 'idle'} left />
      <path d={line.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')} fill="none" stroke="#8a6a33" strokeWidth={2.4} />
      <Tin x={LEFT.x} y={LEFT.y} turn={6} />
      <Tin x={RIGHT.x} y={RIGHT.y} turn={-6} />
      {goes + comes > 0 ? (
        <g transform={`translate(${at.x} ${at.y})`} opacity={goes + comes}>
          <circle r={17} fill={comes ? GREEN : '#ffffff'} stroke={comes ? GREEN : LINE} strokeWidth={2} />
          {comes ? <Tick x={-7} y={0} size={16} colour="#ffffff" /> : <text y={7} textAnchor="middle" fontSize={20} fontWeight={700} fill={LINE}>?</text>}
        </g>
      ) : null}
      <Water t={t} from={0} to={880} level={SEA} foot={440} fill="#a9cfe0" high={5} long={300} opacity={0.93} />
      <Words x={166} y={400} size={18} bold at="middle">
        Your agent
      </Words>
      <Words x={714} y={400} size={18} bold at="middle">
        Your friend’s agent
      </Words>
      <Card x={44} y={82} w={272} h={70} shown={asks}>
        <Words x={20} y={30} size={14} fill={SOFT}>
          You ask
        </Words>
        <Words x={20} y={53} size={18} bold>
          Run the tests in bob-api
        </Words>
      </Card>
      <Card x={536} y={46} w={300} h={122} shown={wants}>
        <Words x={20} y={31} size={14} fill={SOFT}>
          On your friend’s computer
        </Words>
        <Words x={20} y={55} size={18} bold>
          Run the tests in bob-api?
        </Words>
        <rect x={20} y={74} width={104} height={33} rx={9} fill="#eef2f3" />
        <Words x={72} y={96} size={15} bold at="middle">
          Decline
        </Words>
        <g transform={`translate(208 90.5) scale(${1 - press * 0.07})`}>
          <rect x={-72} y={-16.5} width={144} height={33} rx={9} fill={allowed ? GREEN : BLUE} />
          <Words x={allowed ? 10 : 0} y={5.5} size={15} bold at="middle" fill="#ffffff">
            {works > 0 ? 'Running…' : allowed ? 'Allowed' : 'Allow'}
          </Words>
          {allowed ? <Tick x={-44} y={0} size={13} colour="#ffffff" /> : null}
        </g>
        {t > 0.34 && t < 0.56 ? <path transform={`translate(${mix(262, 226, between(t, 0.34, 0.43))} ${mix(150, 97, between(t, 0.34, 0.43)) + press * 2})`} opacity={during(t, 0.34, 0.56)} d="M0 0V21l5.4-5 3.4 7.7 3.3-1.4-3.4-7.6h7.4Z" fill="#111d22" stroke="#ffffff" strokeWidth={1.6} strokeLinejoin="round" /> : null}
      </Card>
      <Card x={44} y={82} w={272} h={70} shown={answer}>
        <Words x={20} y={30} size={14} fill={SOFT}>
          The answer
        </Words>
        <Words x={20} y={53} size={18} bold fill={INK}>
          All 24 tests pass
        </Words>
        <Tick x={176} y={47} size={18} />
      </Card>
    </>
  );
}
