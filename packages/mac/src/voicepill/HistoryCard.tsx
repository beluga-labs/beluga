import { type PointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useGlide } from '../components/use-glide.js';
import { useDictationHistory } from '../lib/dictation-history.js';
import { byDay, clockOf, type Dictated } from '../lib/dictation-history-model.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { fullDate } from '../views/history/history-model.js';
import s from './history-card.module.css';

/** What the keyboard says to it (voice_pill.rs holds the keys while it's open). `stop`: the key was let go. */
export type HistoryKey = 'up' | 'down' | 'paste' | 'copy' | 'stop';
/** An arrow held down goes on, as in any list: the system says only that it went down. */
const REPEATS_AFTER_MS = 380;
const REPEATS_MS = 70;
/** The foot's height (history-card.module.css). */
const FOOT = 38;
/** Forgotten, it closes: the arrows are the app's again. */
const IDLE_MS = 60_000;

interface HistoryCardProps {
  readonly onPaste: (e: Dictated) => void;
  readonly onCopy: (e: Dictated) => void;
  readonly onClose: () => void;
  readonly onTall: (height: number) => void;
  readonly keys: RefObject<((k: HistoryKey) => void) | undefined>;
}

/** Past dictations on the pill, over any app: a click puts one where you're typing. The keyboard stays with that app, but for the keys it shows. */
export function HistoryCard({ onPaste, onCopy, onClose, onTall, keys }: HistoryCardProps) {
  const entries = useDictationHistory();
  const [on, setOn] = useState<string | undefined>();
  const index = Math.max(0, entries.findIndex((e) => e.id === on));
  const its = entries[index];
  const [scrolled, setScrolled] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useGlide(list, mark, its?.id, entries);

  const [used, setUsed] = useState(0);
  const go = (to: number): void => {
    const next = entries[Math.min(entries.length - 1, Math.max(0, to))];
    if (!next) return;
    setOn(next.id);
    if (next === entries[0]) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector(`[data-row="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const step = useRef<(by: number) => void>(() => undefined);
  step.current = (by) => go(index + by);
  const repeating = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hear = useRef<(k: HistoryKey) => void>(() => undefined);
  hear.current = (k) => {
    clearTimeout(repeating.current);
    setUsed((n) => n + 1);
    if (k === 'paste' || k === 'copy') return its && (k === 'paste' ? onPaste : onCopy)(its);
    if (k === 'stop') return;
    const by = k === 'up' ? -1 : 1;
    step.current(by);
    const again = (): void => {
      step.current(by);
      repeating.current = setTimeout(again, REPEATS_MS);
    };
    repeating.current = setTimeout(again, REPEATS_AFTER_MS);
  };
  useEffect(() => {
    keys.current = (k) => hear.current(k);
    return () => {
      keys.current = undefined;
      clearTimeout(repeating.current);
    };
  }, [keys]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const t = setTimeout(() => close.current(), IDLE_MS);
    return () => clearTimeout(t);
  }, [used, on]);

  // The list scrolling under a pointer at rest isn't you pointing at a row.
  const pointer = useRef({ x: -1, y: -1 });
  const point = (e: PointerEvent, id: string): void => {
    const moved = e.clientX !== pointer.current.x || e.clientY !== pointer.current.y;
    const first = pointer.current.x < 0;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (moved && !first) setOn(id);
  };
  // As tall as what's in it: the head, and the rows however far they'd go.
  const rows = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const fit = (): void => onTall(el.offsetTop + el.offsetHeight + FOOT);
      const watch = new ResizeObserver(fit);
      fit();
      watch.observe(el);
      return () => watch.disconnect();
    },
    [onTall],
  );
  return (
    <div className={s.card} role="group" aria-label="Dictation history">
      <div className={cx(s.head, scrolled && s.scrolled)}>
        <strong>{entries.length ? 'Paste something you said' : 'Nothing said yet'}</strong>
      </div>
      <div ref={list} className={s.list} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
        <div ref={rows} className={s.rows}>
          <span ref={mark} className={s.mark} aria-hidden="true" />
          {entries.length ? null : <p className={s.empty}>What you dictate from now on shows here, ready to paste again.</p>}
          {byDay(entries, Date.now()).map((day) => (
            <section key={day.label}>
              <h4>{day.label}</h4>
              {day.entries.map((e) => (
                <div key={e.id} data-row={e.id} className={cx(s.row, e === its && s.on)} onPointerMove={(ev) => point(ev, e.id)}>
                  <button type="button" className={s.words} onClick={() => onPaste(e)}>
                    <span translate="no">{e.text}</span>
                  </button>
                  <time title={fullDate(e.at)}>{clockOf(e.at)}</time>
                  <button type="button" className={s.copy} aria-label="Copy" title="Copy" onClick={() => onCopy(e)}>
                    <Icon name="copy" size={14} />
                  </button>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
      <div className={s.foot}>
        {its ? (
          <>
            <span>
              <kbd>↑↓</kbd> Choose
            </span>
            <button type="button" onClick={() => onPaste(its)}>
              <kbd>↩</kbd> Paste
            </button>
            <button type="button" onClick={() => onCopy(its)}>
              <kbd>{chordLabel('Cmd+C')}</kbd> Copy
            </button>
          </>
        ) : null}
        <button type="button" className={s.close} onClick={onClose}>
          <kbd>esc</kbd> Close
        </button>
      </div>
    </div>
  );
}
