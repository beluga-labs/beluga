import { useCallback, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useGlide } from '../components/use-glide.js';
import { useDictationHistory } from '../lib/dictation-history.js';
import { byDay, clockOf, type Dictated } from '../lib/dictation-history-model.js';
import { fullDate } from '../views/history/history-model.js';
import s from './history-card.module.css';

interface HistoryCardProps {
  readonly onPaste: (e: Dictated) => void;
  readonly onCopy: (e: Dictated) => void;
  readonly onClose: () => void;
  readonly onTall: (height: number) => void;
}

/** Past dictations on the pill, over any app: a click puts one where you're typing. The keyboard stays with that app (but esc). */
export function HistoryCard({ onPaste, onCopy, onClose, onTall }: HistoryCardProps) {
  const entries = useDictationHistory();
  const [over, setOver] = useState<string | undefined>();
  const [scrolled, setScrolled] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  useGlide(list, mark, over, entries);
  // As tall as what's in it: the head, and the rows however far they'd go.
  const rows = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const fit = (): void => onTall(el.offsetTop + el.offsetHeight);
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
        <button type="button" onClick={onClose}>
          Close <kbd>esc</kbd>
        </button>
      </div>
      <div ref={list} className={s.list} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)} onPointerLeave={() => setOver(undefined)}>
        <div ref={rows} className={s.rows}>
          <span ref={mark} className={s.mark} aria-hidden="true" />
          {entries.length ? null : <p className={s.empty}>What you dictate from now on shows here, ready to paste again.</p>}
          {byDay(entries, Date.now()).map((day) => (
            <section key={day.label}>
              <h4>{day.label}</h4>
              {day.entries.map((e) => (
                <div key={e.id} data-row={e.id} className={s.row} onPointerEnter={() => setOver(e.id)}>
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
    </div>
  );
}
