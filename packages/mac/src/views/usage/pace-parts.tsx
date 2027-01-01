import { cx } from '../../components/ui.js';
import s from './pace.module.css';

/** A stretch of time with its two largest parts: "2 days 5 h", "7 h 12 min", "18 min". */
export function stretch(ms: number): ReadonlyArray<{ readonly n: number; readonly unit: string }> {
  const min = Math.round(ms / 60_000);
  const parts = [
    { n: Math.floor(min / 1440), unit: Math.floor(min / 1440) === 1 ? 'day' : 'days' },
    { n: Math.floor(min / 60) % 24, unit: 'h' },
    { n: min % 60, unit: 'min' },
  ];
  const first = parts.findIndex((p) => p.n > 0);
  return first < 0 ? [{ n: min, unit: 'min' }] : parts.slice(first, first + 2).filter((p) => p.n > 0);
}
export const said = (ms: number): string => stretch(ms).map((p) => `${p.n} ${p.unit}`).join(' ');

/** A stretch of time as a big figure. */
export function Figure({ ms }: { readonly ms: number }) {
  return (
    <p className={cx(s.figure, s.saved)} aria-label={said(ms)}>
      {stretch(ms).map((p) => (
        <span key={p.unit}>
          {p.n}
          <small>{p.unit}</small>
        </span>
      ))}
    </p>
  );
}
