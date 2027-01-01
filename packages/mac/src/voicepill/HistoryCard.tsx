import { Icon } from '../components/Icon.js';
import { useDictationHistory } from '../lib/dictation-history.js';
import type { Dictated } from '../lib/dictation-history-model.js';
import { fullDate, timeAgo } from '../views/history/history-model.js';
import s from './history-card.module.css';

interface HistoryCardProps {
  readonly onPaste: (e: Dictated) => void;
  readonly onCopy: (e: Dictated) => void;
  readonly onClose: () => void;
}

/** Past dictations on the pill, over any app: a click puts one where you're typing. The keyboard stays with that app (but esc). */
export function HistoryCard({ onPaste, onCopy, onClose }: HistoryCardProps) {
  const entries = useDictationHistory();
  return (
    <div className={s.card} role="group" aria-label="Dictation history">
      <div className={s.head}>
        <strong>Dictation history</strong>
        <button type="button" onClick={onClose}>
          Close <kbd>esc</kbd>
        </button>
      </div>
      <div className={s.list}>
        {entries.length ? null : <p className={s.empty}>Nothing here yet. What you dictate from now on shows here.</p>}
        {entries.map((e) => (
          <div key={e.id} className={s.row}>
            <button type="button" className={s.words} title="Paste where you’re typing" onClick={() => onPaste(e)}>
              <span translate="no">{e.text}</span>
            </button>
            <time title={fullDate(e.at)}>{timeAgo(e.at)}</time>
            <button type="button" className={s.copy} aria-label="Copy" title="Copy" onClick={() => onCopy(e)}>
              <Icon name="copy" size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
