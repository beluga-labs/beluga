import s from './sea.module.css';

/**
 * The onboarding's backdrop: a calm sea under a pale sky, in flat soft colours. High on the welcome
 * and at the end, low under the steps in between, so the words have the room. Three swells drift
 * past each other; each is drawn twice side by side and moves by one width, so it never jumps.
 * Only transforms move, and with Reduce Motion nothing does.
 */
const SWELLS = [
  'M0 40 C 180 8, 360 8, 600 40 S 1020 72, 1200 40 V 400 H 0 Z',
  'M0 40 C 220 70, 380 70, 600 40 S 980 10, 1200 40 V 400 H 0 Z',
  'M0 40 C 150 16, 420 20, 600 40 S 1050 60, 1200 40 V 400 H 0 Z',
] as const;

export function Sea({ high, still }: { readonly high: boolean; readonly still: boolean }) {
  return (
    <div className={s.sky} aria-hidden="true" data-high={high ? '' : undefined} data-still={still ? '' : undefined}>
      <div className={s.sea}>
        {SWELLS.map((d, i) => (
          <svg key={d} className={s.swell} data-swell={i} viewBox="0 0 2400 400" preserveAspectRatio="none">
            <path d={d} />
            <path d={d} transform="translate(1200 0)" />
          </svg>
        ))}
      </div>
    </div>
  );
}
