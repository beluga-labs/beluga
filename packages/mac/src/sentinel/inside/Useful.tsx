import { ONLY_MATTERS } from '@beluga/core/sentinel/bot-tips.js';
import { botChannel } from '@beluga/core/sentinel/bot.js';
import { usefulOf } from '@beluga/core/sentinel/ends.js';
import { type Sentinel, runsOf } from '@beluga/core/sentinel/model.js';
import { useState } from 'react';
import { useApi } from '../../lib/beluga.js';
import { useSentinelState } from '../use-sentinel.js';
import { Days } from './Days.js';
import s from './inside.module.css';

const OFTEN = 20;
const bubble = (n: number, most: number): number => (n ? 36 + Math.round(Math.sqrt(n / most) * 32) : 36);

/** Whether it was of use, from what is kept: how often it looked, what it found, and what came of that. */
export function Useful({ item }: { item: Sentinel }) {
  const state = useSentinelState();
  const api = useApi();
  const [asked, setAsked] = useState(false);
  const runs = runsOf(state, item.id).filter((r) => r.state === 'done').length;
  const u = usefulOf(state.pod?.ends, item.id, runs);
  // More left alone than settled: it comes too often, and says so itself.
  const less = u.ignored >= 3 && u.ignored > u.settled ? 'You left most of what I found alone. Shall I only come when it matters?' : undefined;
  const facts = [
    { n: u.looks, label: u.looks === 1 ? 'look' : u.looks >= OFTEN ? 'last looks' : 'looks' },
    { n: u.found, label: 'found' },
    { n: u.settled, label: 'settled' },
    { n: u.ignored, label: 'left alone' },
  ];
  const most = Math.max(1, ...facts.map((f) => f.n));
  return (
    <section className={s.block} aria-label="Was I useful?">
      <h3 className={s.title}>Was I useful?</h3>
      <dl className={s.facts}>
        {facts.map((f) => (
          <div key={f.label} data-none={!f.n || undefined}>
            {/* As large as its number, so what came of all the looks shows before it is read. */}
            <dd style={{ width: bubble(f.n, most), height: bubble(f.n, most) }}>{f.n}</dd>
            <dt>{f.label}</dt>
          </div>
        ))}
      </dl>
      {less && item.from?.edit !== false ? (
        <p className={s.offer}>
          {less}{' '}
          <button type="button" className={s.pill} disabled={asked} onClick={() => (setAsked(true), void api.session.submit(ONLY_MATTERS, { channel: botChannel(item.id) }))}>
            {asked ? 'Changing it…' : 'Yes, Do That'}
          </button>
        </p>
      ) : null}
      <Days item={item} />
    </section>
  );
}
