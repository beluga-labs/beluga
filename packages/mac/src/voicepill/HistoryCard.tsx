import { type PointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../components/Icon.js';
import { Marked } from '../components/Marked.js';
import { cx } from '../components/ui.js';
import { glideIntoView, glideTo, press, slideFrom, slipOut, useRowsMotion } from '../components/motion.js';
import { useFirstRows } from '../components/use-first-rows.js';
import { useGlide } from '../components/use-glide.js';
import { forgetDictation, useDictationHistory } from '../lib/dictation-history.js';
import { byDay, clockOf, type Dictated, findDictated, foundIn, lineOf } from '../lib/dictation-history-model.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { fullDate } from '../views/history/history-model.js';
import s from './history-card.module.css';

/**
 * What the keyboard says to it (src-tauri/src/list_keys.rs holds the keys while it's open). `stop`: the
 * key was let go. `left`: you went to another app or field. `command`: ⌘ is down.
 */
export type HistoryKey = 'up' | 'down' | 'first' | 'last' | 'page-up' | 'page-down' | 'paste' | 'copy' | 'delete' | 'undo' | 'settings' | 'erase' | 'escape' | 'left' | 'command' | 'command-up' | 'stop' | `nth:${string}` | `type:${string}`;
/** A key held down goes on, as in any list: the system says only that it went down. */
const REPEATS_AFTER_MS = 380;
const REPEATS_MS = 60;
/** Forgotten, it closes: the keys are the app's again. */
const IDLE_MS = 60_000;
const UNDO_MS = 6_000;
/** ⌘1 to ⌘9 paste the first ones. */
const NUMBERED = 9;
/** The foot's height (history-card.module.css). */
const FOOT = 38;
/** And the search's. */
const SEARCH = 40;

interface HistoryCardProps {
  readonly onPaste: (e: Dictated) => void;
  readonly onCopy: (e: Dictated) => void;
  readonly onClose: () => void;
  readonly onSettings: () => void;
  readonly onTall: (height: number) => void;
  readonly keys: RefObject<((k: HistoryKey) => void) | undefined>;
}

/** Past dictations on the pill, over any app, with all that Beluga's own window does with them (chat/DictationHistory.tsx). Your app keeps its text box: only the keys come here. */
export function HistoryCard({ onPaste, onCopy, onClose, onSettings, onTall, keys }: HistoryCardProps) {
  const all = useDictationHistory();
  const [query, setQuery] = useState('');
  const [on, setOn] = useState<string | undefined>();
  /** Chosen with the keyboard, it opens to all its words. Under the pointer the rows stay where they are. */
  const [whole, setWhole] = useState(false);
  const [numbers, setNumbers] = useState(false);
  const [deleted, setDeleted] = useState<(() => void) | undefined>();
  const [used, setUsed] = useState(0);
  const found = useMemo(() => findDictated(all, query), [all, query]);
  const { rows: drawn, onScroll, reach } = useFirstRows(found, query);
  const days = useMemo(() => byDay(drawn, Date.now()), [drawn]);
  const index = Math.max(0, found.findIndex((e) => e.id === on));
  const its = found[index];
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useGlide(list, mark, its?.id, whole ? drawn : days);

  // As tall as what's in it. A search that finds less doesn't make it jump.
  const tallest = useRef(0);
  const rows = useRef<HTMLDivElement>(null);
  const measured = useCallback(
    (el: HTMLDivElement | null) => {
      rows.current = el;
      if (!el) return;
      const fit = (): void => onTall((tallest.current = Math.max(tallest.current, (list.current?.offsetTop ?? 0) + el.offsetHeight + FOOT)));
      const watch = new ResizeObserver(fit);
      fit();
      watch.observe(el);
      return () => watch.disconnect();
    },
    [onTall],
  );

  useRowsMotion(list, rows, days, whole ? its?.id : undefined);
  // The search's line comes in over the list, which makes room for it.
  const searching = query !== '';
  const searched = useRef(searching);
  useLayoutEffect(() => {
    if (searched.current === searching) return;
    searched.current = searching;
    slideFrom(rows.current, 0, searching ? -SEARCH : SEARCH);
  }, [searching]);
  const foot = useRef<HTMLDivElement>(null);
  const pressed = (k: string): void => press(foot.current?.querySelector(`[data-key="${k}"]`));
  const rowOf = (e: Dictated): HTMLElement | null | undefined => rows.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(e.id)}"]`);

  const show = (e: Dictated | undefined): void => {
    if (!e) return;
    flushSync(() => {
      reach(found.indexOf(e) + 1);
      setOn(e.id);
      setWhole(true);
    });
    if (e === found[0]) glideTo(list.current, rows.current, 0);
    else glideIntoView(list.current, rows.current, rowOf(e), 6);
  };
  const go = (to: number): void => show(found[Math.min(found.length - 1, Math.max(0, to))]);
  // Drawn at once: ↩ right after the last letter pastes what that letter found.
  const search = (next: (q: string) => string): void => {
    flushSync(() => {
      setQuery(next);
      setOn(undefined);
      setWhole(false);
    });
    list.current?.scrollTo({ top: 0 });
  };
  const remove = (e: Dictated): void => {
    slipOut(rows.current, rowOf(e));
    setOn((found[index + 1] ?? found[index - 1])?.id);
    const back = forgetDictation(e.id);
    setDeleted(() => () => (back(), setOn(e.id)));
  };
  const undo = (): void => {
    deleted?.();
    setDeleted(undefined);
  };
  const escape = (): void => (query ? search(() => '') : onClose());

  const repeating = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hear = useRef<(k: HistoryKey) => void>(() => undefined);
  const does = (k: HistoryKey): void => {
    if (k.startsWith('type:')) return search((q) => (q + k.slice('type:'.length)).trimStart());
    if (k.startsWith('nth:')) {
      const nth = found[Number(k.slice('nth:'.length)) - 1];
      return nth && onPaste(nth);
    }
    if (k === 'up' || k === 'down') return go(index + (k === 'up' ? -1 : 1));
    if (k === 'first' || k === 'last') return go(k === 'first' ? 0 : found.length - 1);
    if (k === 'page-up' || k === 'page-down') return list.current ? glideTo(list.current, rows.current, list.current.scrollTop + (k === 'page-up' ? -0.85 : 0.85) * list.current.clientHeight) : undefined;
    if (k === 'erase') return search((q) => [...q].slice(0, -1).join(''));
    if (k === 'paste') return its && onPaste(its);
    if (k === 'copy') return its && onCopy(its);
    if (k === 'delete') return its && remove(its);
    if (k === 'undo') return undo();
    if (k === 'settings') return onSettings();
    if (k === 'escape') {
      pressed(k);
      return escape();
    }
    if (k === 'left') return onClose();
    if (k === 'command' || k === 'command-up') setNumbers(k === 'command');
  };
  hear.current = does;
  useEffect(() => {
    keys.current = (k) => {
      clearTimeout(repeating.current);
      setUsed((n) => n + 1);
      hear.current(k);
      if (k !== 'up' && k !== 'down' && k !== 'erase') return;
      const again = (): void => {
        hear.current(k);
        repeating.current = setTimeout(again, REPEATS_MS);
      };
      repeating.current = setTimeout(again, REPEATS_AFTER_MS);
    };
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
  useEffect(() => {
    if (!deleted) return;
    const t = setTimeout(() => setDeleted(undefined), UNDO_MS);
    return () => clearTimeout(t);
  }, [deleted]);

  // The list moving under a pointer at rest isn't you pointing at a row.
  const pointer = useRef<{ readonly x: number; readonly y: number } | undefined>(undefined);
  const point = (e: PointerEvent, id: string): void => {
    const was = pointer.current;
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!was || (was.x === e.clientX && was.y === e.clientY) || id === its?.id) return;
    setOn(id);
    setWhole(false);
  };
  return (
    <div className={s.card} role="group" aria-label="Dictation history">
      {query ? (
        <div className={s.search} role="status">
          <Icon name="search" size={14} />
          <span translate="no">
            {[...query].map((c, i) => (
              <b key={i}>{c}</b>
            ))}
          </span>
          <i aria-hidden="true" />
        </div>
      ) : null}
      <div ref={list} className={s.list} onScroll={onScroll}>
        <div ref={measured} className={s.rows}>
          <span ref={mark} className={s.mark} aria-hidden="true" />
          {found.length ? null : <p className={s.empty}>{all.length ? 'You didn’t say that here' : 'What you dictate from now on shows here, ready to paste again.'}</p>}
          {days.map((day) => (
            <section key={day.label}>
              <h4 data-moves={`day ${day.label}`}>{day.label}</h4>
              {day.entries.map((e) => {
                const chosen = e === its;
                // Its two lines begin near what was found; open, it has all its words.
                const text = query && !(chosen && whole) ? lineOf(e.text, query) : e.text;
                const nth = numbers ? found.indexOf(e) + 1 : 0;
                return (
                  <div key={e.id} data-row={e.id} data-moves={e.id} className={cx(s.row, chosen && s.on, chosen && whole && s.whole, numbers && s.numbered)} onPointerMove={(ev) => point(ev, e.id)}>
                    <button type="button" className={s.words} onClick={() => onPaste(e)}>
                      <span translate="no">{query ? <Marked text={text} ranges={foundIn(text, query)} /> : text}</span>
                    </button>
                    <time title={fullDate(e.at)}>{nth > 0 && nth <= NUMBERED ? <span key="n">{chordLabel(`Cmd+${nth}`)}</span> : <span key="t">{clockOf(e.at)}</span>}</time>
                    <button type="button" className={s.copy} aria-label="Copy" title="Copy" onClick={() => onCopy(e)}>
                      <Icon name="copy" size={14} />
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
      <div ref={foot} className={s.foot}>
        {deleted ? (
          <>
            <span role="status" className={s.comes}>
              Deleted
            </span>
            <button type="button" className={s.comes} onClick={undo}>
              <kbd>{chordLabel('Cmd+Z')}</kbd> Undo
            </button>
          </>
        ) : all.length ? (
          <span key={query ? found.length : 'hint'} className={s.turns}>
            {query ? `${found.length} found` : 'Type to find'}
          </span>
        ) : null}
        <span className={s.gap} />
        {its ? (
          <>
            <button type="button" onClick={() => onPaste(its)}>
              <kbd>↩</kbd> Paste
            </button>
            <button type="button" onClick={() => onCopy(its)}>
              <kbd>{chordLabel('Cmd+C')}</kbd> Copy
            </button>
            {deleted ? null : (
              <button type="button" onClick={() => remove(its)}>
                <kbd>{chordLabel('Cmd+Backspace')}</kbd> Delete
              </button>
            )}
          </>
        ) : null}
        <button type="button" data-key="escape" onClick={escape}>
          <kbd>esc</kbd> {query ? 'Clear' : 'Close'}
        </button>
      </div>
    </div>
  );
}
