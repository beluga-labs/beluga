import * as Dialog from '@radix-ui/react-dialog';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../components/Icon.js';
import { Marked } from '../components/Marked.js';
import { Button, cx, IconButton } from '../components/ui.js';
import { flyTo, glideIntoView, glideTo, press, slipOut, useRowsMotion, useTurn } from '../components/motion.js';
import { useFirstRows } from '../components/use-first-rows.js';
import { useGlide } from '../components/use-glide.js';
import { useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { accelLabel } from '../lib/dictation-model.js';
import { closeHistorySheet, forgetDictation, type PasteSpot, useDictationHistory, useHistorySheet, VOICE_SETTINGS } from '../lib/dictation-history.js';
import { byDay, clockOf, type Dictated, findDictated, foundIn, lineOf } from '../lib/dictation-history-model.js';
import { thisComputer } from '../lib/os-words.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel, primaryKey } from '../lib/shortcuts-model.js';
import { keptFor } from '../voicepill/history-words.js';
import { fullDate } from '../views/history/history-model.js';
import s from './dictation-history.module.css';

/**
 * Your past dictations, over Beluga's window (Settings › Voice › History): the list by day, and beside
 * it the words you're on, set large as you said them. ↩ or a double click puts them where you were
 * typing. Over other apps the pill shows them (voicepill/HistoryCard.tsx).
 */
export function DictationHistory() {
  const open = useHistorySheet();
  const on = usePrefs().voiceHistory;
  const { client, ui } = useBeluga();
  useEffect(() => {
    const settings = (): void => ui.patch({ settings: 'voice' });
    document.addEventListener(VOICE_SETTINGS, settings);
    return () => document.removeEventListener(VOICE_SETTINGS, settings);
  }, [ui]);
  const shown = Boolean(open && on);
  /** It closes with the words on their way: down to the field. */
  const [sends, setSends] = useState(false);
  useEffect(() => {
    if (shown) setSends(false);
  }, [shown]);
  // What it opened with stays while it closes.
  const spot = useRef<PasteSpot | undefined>(undefined);
  if (open) spot.current = open.spot;
  /** Put in once the sheet has let go of the keyboard. */
  const picked = useRef<string | undefined>(undefined);
  const say = (text: string, level: 'info' | 'warn'): void => client.store.dispatch({ type: 'toast', text, level });
  const pasteIt = (ev: Event): void => {
    const words = picked.current;
    picked.current = undefined;
    if (words === undefined || !spot.current) return;
    ev.preventDefault();
    if (spot.current.put(words)) return;
    void copyText(words).then(
      () => say('That text field is gone, so it’s on the clipboard', 'info'),
      () => say('Couldn’t paste that', 'warn'),
    );
  };
  return (
    <Dialog.Root open={shown} onOpenChange={(v) => (v ? undefined : closeHistorySheet())}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={cx(s.sheet, sends && s.sends)} aria-describedby={undefined} onCloseAutoFocus={pasteIt}>
          <Dialog.Title className="visually-hidden">Dictation history</Dialog.Title>
          <Body
            pastes={Boolean(spot.current)}
            onPaste={(e, from) => {
              picked.current = e.text;
              flyTo(e.text, from, spot.current?.at(), s.flies);
              setSends(true);
              closeHistorySheet();
            }}
            onCantCopy={() => say('Couldn’t copy that', 'warn')}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** "Copied" and Undo stay this long. */
const COPIED_MS = 1_400;
const UNDO_MS = 6_000;
/** ⌘1 to ⌘9 paste the first ones. */
const NUMBERED = 9;

interface BodyProps {
  /** There's a place to paste into; else they're copied. */
  readonly pastes: boolean;
  /** `from`: where its words are on the screen. */
  readonly onPaste: (e: Dictated, from: DOMRect | undefined) => void;
  readonly onCantCopy: () => void;
}

function Body({ pastes, onPaste, onCantCopy }: BodyProps) {
  const { ui } = useBeluga();
  const prefs = usePrefs();
  const all = useDictationHistory();
  const [query, setQuery] = useState('');
  const [on, setOn] = useState<string | undefined>();
  const [copied, setCopied] = useState<string | undefined>();
  const [deleted, setDeleted] = useState<(() => void) | undefined>();
  const [numbers, setNumbers] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const found = useMemo(() => findDictated(all, query), [all, query]);
  const { rows: drawn, onScroll, reach } = useFirstRows(found, query);
  const days = useMemo(() => byDay(drawn, Date.now()), [drawn]);
  const index = Math.max(0, found.findIndex((e) => e.id === on));
  const its = found[index];
  useGlide(list, mark, its?.id, drawn);
  useRowsMotion(list, rows, days);
  useTurn(words, its?.id, index);
  useEffect(() => void words.current?.scrollTo({ top: 0 }), [its?.id]);

  useEffect(() => {
    if (copied === undefined) return;
    const t = setTimeout(() => setCopied(undefined), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  useEffect(() => {
    if (!deleted) return;
    const t = setTimeout(() => setDeleted(undefined), UNDO_MS);
    return () => clearTimeout(t);
  }, [deleted]);
  useEffect(() => {
    const off = (): void => setNumbers(false);
    window.addEventListener('blur', off);
    return () => window.removeEventListener('blur', off);
  }, []);

  const rowOf = (e: Dictated): HTMLElement | null | undefined => rows.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(e.id)}"]`);
  const go = (to: number): void => {
    const next = found[Math.min(found.length - 1, Math.max(0, to))];
    if (!next) return;
    flushSync(() => {
      reach(found.indexOf(next) + 1);
      setOn(next.id);
    });
    // The first one shows its day too.
    if (next === found[0]) glideTo(list.current, rows.current, 0);
    else glideIntoView(list.current, rows.current, rowOf(next), 10);
  };
  const copy = (e: Dictated): void => {
    press(copyButton.current);
    void copyText(e.text).then(() => setCopied(e.id), onCantCopy);
  };
  const paste = (e: Dictated): void => onPaste(e, (e === its ? words.current?.firstElementChild : rowOf(e))?.getBoundingClientRect());
  const pick = (e: Dictated): void => (pastes ? paste(e) : copy(e));
  const remove = (e: Dictated): void => {
    slipOut(rows.current, rowOf(e));
    setOn((found[index + 1] ?? found[index - 1])?.id);
    const back = forgetDictation(e.id);
    setDeleted(() => () => (back(), setOn(e.id)));
    input.current?.focus();
  };

  const undo = (): void => {
    deleted?.();
    setDeleted(undefined);
    // Its button goes, and the keys with it.
    input.current?.focus();
  };

  const toSettings = (): void => {
    closeHistorySheet();
    ui.patch({ settings: 'voice' });
  };

  const keys = (e: KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return;
    const primary = primaryKey(e.nativeEvent);
    setNumbers(primary && !e.shiftKey && !e.altKey);
    const does = ((): (() => void) | undefined => {
      if (e.key === 'ArrowDown') return () => go(primary ? found.length - 1 : index + 1);
      if (e.key === 'ArrowUp') return () => go(primary ? 0 : index - 1);
      // On a button, ↩ is the button's.
      if (e.key === 'Enter' && !(e.target as Element).closest('button')) return () => its && pick(its);
      if (e.key === 'PageDown' || e.key === 'PageUp') return () => words.current?.scrollBy({ top: (e.key === 'PageDown' ? 0.85 : -0.85) * words.current.clientHeight, behavior: 'smooth' });
      if (!primary || e.shiftKey || e.altKey) return undefined;
      if (e.key === ',') return toSettings;
      // Otherwise it's about what you typed in the search.
      if (e.key.toLowerCase() === 'z' && deleted) return undo;
      const nth = /^[1-9]$/.test(e.key) ? found[Number(e.key) - 1] : undefined;
      if (nth) return () => pick(nth);
      if (e.key === 'Backspace' && !query) return () => its && remove(its);
      // Words you marked copy as ever.
      const marked = Boolean(window.getSelection()?.toString()) || (input.current && input.current.selectionStart !== input.current.selectionEnd);
      if (e.key.toLowerCase() === 'c' && !marked) return () => its && copy(its);
      return undefined;
    })();
    // Typing searches, wherever you are in it.
    if (!does && !primary && !e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1 && e.key !== ' ' && e.target !== input.current) input.current?.focus();
    if (!does) return;
    e.preventDefault();
    does();
  };

  const talk = prefs.voiceShortcut ? accelLabel(prefs.voiceShortcut) : undefined;
  return (
    <div className={s.body} onKeyDown={keys} onKeyUp={(e) => setNumbers(primaryKey(e.nativeEvent))}>
      <div className={s.top}>
        <Icon name="search" size={16} />
        <input
          ref={input}
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="dictation-history"
          aria-label="Find something you said"
          aria-activedescendant={its ? `said-${its.id}` : undefined}
          value={query}
          spellCheck={false}
          placeholder="Find something you said"
          onChange={(e) => {
            setQuery(e.target.value);
            setOn(undefined);
            list.current?.scrollTo({ top: 0 });
          }}
        />
        <IconButton
          icon="gear"
          label={keptFor(prefs.voiceHistoryKeep, thisComputer())}
          keys={chordLabel('Cmd+,')}
          onClick={toSettings}
        />
      </div>
      {all.length || deleted ? (
        <div className={s.panes}>
          <div ref={list} id="dictation-history" className={s.list} role="listbox" aria-label="Dictation history" onScroll={onScroll}>
            <div ref={rows} className={s.rows}>
            <span ref={mark} className={s.mark} aria-hidden="true" />
            {found.length ? null : <p className={s.none}>{all.length ? 'You didn’t say that here' : 'Nothing left'}</p>}
            {days.map((day) => (
              <div key={day.label} role="group" aria-label={day.label}>
                <div className={s.day} data-moves={`day ${day.label}`}>{day.label}</div>
                {day.entries.map((e) => {
                  const line = lineOf(e.text, query);
                  const nth = found.indexOf(e) + 1;
                  return (
                    <div key={e.id} id={`said-${e.id}`} data-row={e.id} data-moves={e.id} role="option" aria-selected={e === its} className={s.row} onMouseDown={(ev) => ev.preventDefault()} onClick={() => setOn(e.id)} onDoubleClick={() => pick(e)}>
                      <span className={s.line} translate="no">
                        <Marked text={line} ranges={foundIn(line, query)} />
                      </span>
                      <span className={s.when} title={fullDate(e.at)}>{numbers && nth <= NUMBERED ? <kbd key="n" className={s.swaps}>{chordLabel(`Cmd+${nth}`)}</kbd> : <span key="t" className={s.swaps}>{clockOf(e.at)}</span>}</span>
                    </div>
                  );
                })}
              </div>
            ))}
            </div>
          </div>
          <div className={s.pane}>
            {its ? (
              <>
                <div ref={words} className={cx(s.words, its.text.length < SHORT ? s.short : its.text.length < MIDDLING && s.middling)} translate="no" tabIndex={-1}>
                  <span>
                    <Marked text={its.text} ranges={foundIn(its.text, query)} />
                  </span>
                </div>
                <div className={s.does}>
                  {pastes ? (
                    <Button variant="primary" size="large" onClick={() => paste(its)}>
                      Paste <kbd>↩</kbd>
                    </Button>
                  ) : null}
                  <Button ref={copyButton} size="large" variant={pastes ? 'plain' : 'primary'} className={s.copy} onClick={() => copy(its)}>
                    <span key={copied === its.id ? 'done' : 'copy'} className={cx(s.label, copied === its.id && s.done)}>
                      <Icon name={copied === its.id ? 'check' : 'copy'} size={16} />
                      {copied === its.id ? 'Copied' : 'Copy'}
                    </span>{' '}
                    <kbd>{chordLabel('Cmd+C')}</kbd>
                  </Button>
                  <span className={s.gap} />
                  {deleted ? <Undo onUndo={undo} /> : null}
                  <IconButton icon="trash" label="Delete" keys={chordLabel('Cmd+Backspace')} onClick={() => remove(its)} />
                </div>
              </>
            ) : deleted ? (
              <div className={cx(s.does, s.alone)}>
                <Undo onUndo={undo} />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className={s.empty}>
          <p>Nothing said yet</p>
          <span>{talk ? `Hold ${talk} and talk. Your words wait here to be pasted again.` : 'Click the microphone beside Send and talk. Your words wait here to be pasted again.'}</span>
        </div>
      )}
    </div>
  );
}

/** A few words are set large, a paragraph to be read. */
const SHORT = 90;
const MIDDLING = 260;

function Undo({ onUndo }: { readonly onUndo: () => void }) {
  return (
    <span className={s.deleted} role="status">
      Deleted
      <Button variant="quiet" onClick={onUndo}>
        Undo <kbd>{chordLabel('Cmd+Z')}</kbd>
      </Button>
    </span>
  );
}
