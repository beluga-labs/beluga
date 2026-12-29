import type { Who } from '../../onboarding/voyage-model.js';
import { Card, GREEN, SOFT, Tick, Whale, Words } from './parts.js';
import { between, clamp, during, mix, pop, sway, TAU } from './time.js';

/** Close the laptop: a room, a day and a night. The lid shuts, the little server by the wall works on, and in the morning it is done. */
const KEEPER: Who = { species: 'orca', tint: 'navy', wears: 'nightcap' };
const DESK = 338;
const STEPS = ['Install', 'Build', 'Test'] as const;

const channel = (hex: string, i: number): number => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
const blend = (a: string, b: string, k: number): string => `rgb(${[0, 1, 2].map((i) => Math.round(mix(channel(a, i), channel(b, i), k))).join(' ')})`;

function Laptop({ open, dark }: { readonly open: number; readonly dark: number }) {
  const high = 132 * open;
  return (
    <g transform={`translate(196 ${DESK})`}>
      {high > 3 ? (
        <>
          <path d={`M-96 -12L${-96 + (1 - open) * 10} ${-12 - high}H${96 - (1 - open) * 10}L96 -12Z`} fill="#33424b" stroke="#22303a" strokeWidth={3} strokeLinejoin="round" />
          <g transform={`translate(0 -12) scale(1 ${open})`}>
            <rect x={-86} y={-124} width={172} height={114} rx={4} fill={blend('#f7fafb', '#dfe7ea', dark)} />
            <rect x={-86} y={-124} width={46} height={114} rx={4} fill="#e4ecef" />
            {[0, 1, 2].map((i) => (
              <rect key={i} x={-79} y={-112 + i * 15} width={32} height={7} rx={3.5} fill={i === 1 ? '#7fb3d8' : '#c3d0d5'} />
            ))}
            <rect x={14} y={-112} width={62} height={16} rx={8} fill="#cfe3f7" />
            {[0, 1, 2].map((i) => (
              <rect key={i} x={-30} y={-84 + i * 14} width={[88, 70, 80][i]} height={7} rx={3.5} fill="#c3d0d5" />
            ))}
            <rect x={-30} y={-34} width={106} height={17} rx={8} fill="#ffffff" stroke="#c3d0d5" />
          </g>
        </>
      ) : null}
      <path d="M-112 -12H112L118 0H-118Z" fill="#a9b7bd" stroke="#22303a" strokeWidth={3} strokeLinejoin="round" />
    </g>
  );
}

function Server({ t }: { readonly t: number }) {
  return (
    <g transform={`translate(700 ${DESK})`}>
      <rect x={-62} y={-154} width={124} height={152} rx={12} fill="#e9d7b8" stroke="#22303a" strokeWidth={3} />
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(-48 ${-140 + i * 45})`}>
          <rect width={96} height={35} rx={7} fill="#33424b" />
          {[0, 1, 2].map((l) => (
            <circle key={l} cx={15 + l * 14} cy={17.5} r={4} fill={l === 0 ? '#6fd39a' : '#f2c879'} opacity={l === 0 ? 1 : 0.35 + 0.65 * (Math.sin(TAU * (t * (14 + l * 5 + i * 3) + i * 0.3)) > 0 ? 1 : 0)} />
          ))}
          <path d="M62 11V24M70 11V24M78 11V24M86 11V24" stroke="#5d707a" strokeWidth={3} strokeLinecap="round" />
        </g>
      ))}
    </g>
  );
}

export function Night({ t }: { readonly t: number }) {
  const dark = between(t, 0.17, 0.32) * (1 - between(t, 0.84, 0.97));
  const open = 1 - between(t, 0.13, 0.2) * (1 - between(t, 0.88, 0.95));
  const done = clamp((t - 0.04) / 0.72);
  const shown = 1 - during(t, 0.965, 1.035, 0.03);
  const card = t < 0.03 ? pop(between(t, 0, 0.03)) : shown;
  // The sun goes down past the window, the moon comes over it.
  const sun = { x: 440, y: mix(150, 330, between(t, 0.1, 0.27)) - 180 * between(t, 0.85, 0.99) };
  const moon = clamp((t - 0.25) / 0.62);
  const lit = during(t, 0.78, 0.96, 0.02);
  return (
    <>
      <rect width={880} height={440} fill={blend('#f5e9d8', '#2b3654', dark)} />
      <clipPath id="window">
        <rect x={352} y={48} width={176} height={196} rx={88} />
      </clipPath>
      <g clipPath="url(#window)">
        <rect x={352} y={48} width={176} height={196} fill={blend('#bfe0ee', '#141d38', dark)} />
        <circle cx={sun.x} cy={sun.y} r={34} fill="#f8b567" />
        {[[380, 104], [486, 92], [500, 166], [402, 188], [446, 72], [470, 206]].map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={2} fill="#ffffff" opacity={dark * (0.55 + 0.45 * sway(t, 5, i * 0.21))} />
        ))}
        {moon > 0 && moon < 1 ? <circle cx={mix(330, 550, moon)} cy={176 - 74 * Math.sin(Math.PI * moon)} r={25} fill="#f6efcf" /> : null}
      </g>
      <rect x={352} y={48} width={176} height={196} rx={88} fill="none" stroke={blend('#ffffff', '#4a5a80', dark)} strokeWidth={11} />
      <path d="M440 48V244M352 150H528" stroke={blend('#ffffff', '#4a5a80', dark)} strokeWidth={6} />
      <rect y={DESK} width={880} height={102} fill={blend('#d9a873', '#5a4a55', dark)} />
      <rect y={DESK} width={880} height={9} fill={blend('#e8bd8c', '#6d5b66', dark)} />
      <Laptop open={open} dark={dark} />
      <Server t={t} />
      {/* The keeper, in a tub. */}
      <Whale who={KEEPER} x={560} y={DESK - 54 + 2.5 * sway(t, 4)} size={118} turn={3 * sway(t, 2)} mood={lit > 0.5 ? 'happy' : 'idle'} />
      <path d={`M494 ${DESK - 56}H626L614 ${DESK - 2}Q613 ${DESK} 608 ${DESK}H512Q507 ${DESK} 506 ${DESK - 2}Z`} fill="#8fb9c9" stroke="#22303a" strokeWidth={3} strokeLinejoin="round" />
      <path d={`M498 ${DESK - 38}H622`} stroke="#22303a" strokeWidth={2} opacity={0.35} />
      {/* The phone hears of it. */}
      <g transform={`translate(${368 + (lit > 0.2 ? 1.6 * Math.sin(TAU * t * 60) * during(t, 0.79, 0.83, 0.01) : 0)} ${DESK - 2})`}>
        <rect x={-25} y={-92} width={50} height={92} rx={9} fill="#22303a" />
        <rect x={-20} y={-86} width={40} height={80} rx={5} fill={blend('#46565f', '#ffffff', lit)} />
        {lit > 0.05 ? (
          <g opacity={lit}>
            <circle cy={-46} r={13} fill={GREEN} />
            <Tick x={-6} y={-46} size={13} colour="#ffffff" />
          </g>
        ) : null}
      </g>
      <Card x={596} y={34} w={240} h={122} shown={card} dark={dark > 0.5}>
        <Words x={18} y={29} size={14} fill={dark > 0.5 ? '#a9bac4' : SOFT}>
          On your server
        </Words>
        {STEPS.map((step, i) => {
          const part = clamp(done * 3 - i);
          return (
            <g key={step} transform={`translate(18 ${43 + i * 25})`}>
              <Words x={0} y={14} size={15} bold fill={dark > 0.5 ? '#f1f5f7' : '#17323c'}>
                {step}
              </Words>
              <rect x={64} y={5} width={114} height={8} rx={4} fill={dark > 0.5 ? '#3c4d59' : '#e3ebed'} />
              <rect x={64} y={5} width={Math.max(0.01, 114 * part)} height={8} rx={4} fill={part === 1 ? '#3fae6f' : '#4f9be0'} />
              {part === 1 ? <Tick x={188} y={9} size={13} colour="#3fae6f" /> : null}
            </g>
          );
        })}
      </Card>
    </>
  );
}
