import { motion } from 'motion/react';
import { Creature } from '../sentinel/bot/Creature.js';
import { Petunias } from '../sentinel/bot/Petunias.js';
import { useWindowSize } from './Voyage.js';
import { POD, guideOn, scaleOf } from './voyage-model.js';
import s from './voyage.module.css';

/**
 * The last step: no water any more. The beluga, its bowl and the pod float weightless in the
 * wormhole, and when you go it pulls them in, one after the other, the petunias last.
 */

/** Its middle across and down (0 to 1), its width, and which one goes in first. */
const PLACES = [
  { id: 'humpback', x: 0.17, y: 0.3, size: 168, turn: 1 },
  { id: 'orca', x: 0.84, y: 0.66, size: 158, turn: 2 },
  { id: 'calf', x: 0.24, y: 0.76, size: 104, turn: 0 },
  { id: 'river', x: 0.79, y: 0.24, size: 118, turn: 3 },
  { id: 'petunias', x: 0.655, y: 0.4, size: 84, turn: 5 },
  { id: 'guide', x: 0.5, y: 0, size: 236, turn: 4 },
] as const;

export function Drifters({ pulled }: { readonly pulled: boolean }) {
  const { w, h } = useWindowSize();
  const k = scaleOf(w, h);
  return (
    <div className={s.drifters} aria-hidden="true">
      {PLACES.map((p, i) => {
        const size = Math.round(p.size * k);
        const x = p.x * w - size / 2;
        // The guide is over the words, wherever they are.
        const y = (p.id === 'guide' ? h / 2 - 132 : p.y * h) - size * 0.4;
        const mate = POD.find((m) => m.id === p.id);
        return (
          <motion.div
            key={p.id}
            className={s.drifter}
            style={{ width: size }}
            initial={{ x, y: h + 60, rotate: -24, scale: 1, opacity: 1 }}
            animate={pulled ? { x: [null, w / 2 - size / 2 + (w / 2 - p.x * w) * 0.18, w / 2 - size / 2], y: [null, h / 2 - size * 0.4 - (h / 2 - y) * 0.1, h / 2 - size * 0.4], rotate: 300, scale: [null, 0.42, 0], opacity: [null, 1, 0] } : { x, y, rotate: 0, scale: 1, opacity: 1 }}
            transition={pulled ? { duration: 1.15, delay: 0.12 + p.turn * 0.17, ease: [0.55, 0, 0.75, 0.4], times: [0, 0.72, 1] } : { type: 'spring', stiffness: 46, damping: 13, delay: 0.1 + i * 0.09 }}
          >
            <span className={s.weightless} style={{ animationDelay: `${-i * 1.7}s`, animationDuration: `${6 + (i % 3)}s` }}>
              {p.id === 'petunias' ? <Petunias size={size} does="falls" /> : <Creature bot={mate?.who ?? guideOn('ready')} className={mate ? undefined : s.hat} mood="working" size={size} />}
            </span>
          </motion.div>
        );
      })}
    </div>
  );
}
