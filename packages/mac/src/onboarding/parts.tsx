import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { cx } from '../components/ui.js';
import { SPRING } from './fx.js';
import s from './onboarding.module.css';

/** The onboarding's small controls: one line of a card, and a choice of two or three. */

export function Line({ label, detail, icon, children }: { readonly label: string; readonly detail?: ReactNode; readonly icon?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className={s.line}>
      {icon}
      <span className={s.lineText}>
        <span className={s.lineLabel}>{label}</span>
        {detail ? <span className={s.lineDetail}>{detail}</span> : null}
      </span>
      <span className={s.lineControl}>{children}</span>
    </div>
  );
}

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** The selection slides between them. */
export function Choice<T extends string>({ label, value, options, onChange }: { readonly label: string; readonly value: T | undefined; readonly options: ReadonlyArray<Option<T>>; readonly onChange: (v: T) => void }) {
  return (
    <span className={s.choice} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={cx(s.choiceItem, value === o.value && s.choiceOn)} onClick={() => onChange(o.value)}>
          {value === o.value ? <motion.span layoutId={`choice-${label}`} className={s.choicePill} transition={SPRING} /> : null}
          <span className={s.choiceLabel}>{o.label}</span>
        </button>
      ))}
    </span>
  );
}

/** A row of colours, the picked one ringed. */
export function Dots({ label, value, options, onChange }: { readonly label: string; readonly value: string; readonly options: ReadonlyArray<{ readonly value: string; readonly label: string; readonly background: string; readonly dot?: string }>; readonly onChange: (v: string) => void }) {
  return (
    <span className={s.dots} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} aria-label={o.label} title={o.label} className={s.dot} style={{ background: o.background }} onClick={() => onChange(o.value)}>
          {o.dot ? <i style={{ background: o.dot }} /> : null}
          {value === o.value ? <motion.span layoutId={`dots-${label}`} className={s.dotRing} transition={SPRING} /> : null}
        </button>
      ))}
    </span>
  );
}
