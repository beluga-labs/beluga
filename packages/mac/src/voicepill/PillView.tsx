import type { PillLevel } from '@beluga/shared/voice-pill.js';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { dictationWave, type DictationState, gettingLine } from '../lib/dictation.js';
import { accelLabel } from '../lib/dictation-model.js';
import { type DictationAnswer, type Question, questionOf } from '../lib/dictation-question.js';
import { usePrefs } from '../lib/prefs.js';
import { VoicePill } from '../voice/VoicePill.js';
import { pillScale } from './pill-look.js';
import { CORNERS, curvesFrom, PillShape, TAB } from './PillShape.js';
import { Teleprompter } from './Teleprompter.js';
import s from './voicepill.module.css';

/** The voice pill itself, drawn from what's going on: over other apps (VoicePillWindow.tsx), in a browser's page, and in Settings' preview. */

const wordsOf = (d: DictationState): string => (d.kind === 'listening' || d.kind === 'writing' ? d.phrases.map((p) => p.text ?? '').join(' ').trim() : '');

/** The words drift away when you've been quiet this long, and come back with the next one. */
const QUIET_MS = 2_600;
/** The model still coming, as you wait for it. */
const comingLine = (d: DictationState): string => {
  const its = d.kind === 'getting' ? d : d.kind === 'writing' ? d.getting : undefined;
  return its && its.progress > 0 ? gettingLine(its) : '';
};
/** Its size: a round mark, the bars alone, or the bars in a tab on one line of words (PillShape.tsx). */
const ROUND = 36;
const BARS = { width: TAB, height: 30 };
const OPEN = 54;
/** The room beside the words, and before what it says at the end (after its mark). */
const SIDES = 40;
const MARK = 58;
/** The card that asks. It waits for you as long as it takes, as the message box does. */
const CARD = 348;
/** The card with your past dictations (history-card.module.css): as tall as they are, up to this. */
/** And its way out (voicepill.module.css). */
const LIST_LEAVES_MS = 130;
const LIST = { width: 420, height: 312 };

/** The last word on it: where your words went, or what went wrong. */
export type SaidKind = 'pasted' | 'unsure' | 'copied' | 'moved' | 'waits' | 'instead' | 'error';
export interface Said {
  readonly kind: SaidKind;
  readonly text: string;
}
const MARKS: Readonly<Record<SaidKind, 'alert' | 'copy' | 'check'>> = { pasted: 'check', waits: 'check', instead: 'check', unsure: 'copy', copied: 'copy', moved: 'copy', error: 'alert' };

interface PillProps {
  readonly state: DictationState;
  readonly there: boolean;
  readonly said?: Said | undefined;
  /** A model works on what you said: what it's doing. */
  readonly shaping?: string | undefined;
  readonly levels?: () => readonly PillLevel[];
  /** It shows in a box of a page (a preview), not in a window of its own. */
  readonly boxed?: boolean;
  /** Your past dictations (HistoryCard.tsx), in place of everything else. It says how tall it is. */
  readonly history?: (onTall: (height: number) => void) => ReactNode;
  readonly onAnswer: (answer: DictationAnswer) => void;
}

/** The pill, from what's going on: never larger than what it says. */
export function PillView({ state: d, there, said, shaping, levels = dictationWave, boxed, history, onAnswer }: PillProps) {
  const prefs = usePrefs();
  const look = prefs.voiceLook;
  const words = prefs.voicePillWords ? wordsOf(d) : '';
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    if (!words) return;
    const t = setTimeout(() => setResting(true), QUIET_MS);
    return () => clearTimeout(t);
  }, [words]);
  const news = said && said.kind !== 'pasted' ? said.text : shaping ? shaping : comingLine(d);
  // What leaves keeps its text while it fades.
  const kept = useRef({ words: '', news: '' });
  if (words) kept.current.words = words;
  if (!there && !words) kept.current.words = '';
  if (news) kept.current.news = news;
  // The list fades while the pill closes around it (or turns into the mark).
  const lastList = useRef(history);
  const [fades, setFades] = useState(false);
  const listed = Boolean(history);
  if (history) lastList.current = history;
  const [wasListed, setWasListed] = useState(listed);
  // While it's drawn, not after: the list never goes and comes back.
  if (wasListed !== listed) {
    setWasListed(listed);
    setFades(!listed);
  }
  useEffect(() => {
    if (!fades) return;
    const t = setTimeout(() => setFades(false), LIST_LEAVES_MS);
    return () => clearTimeout(t);
  }, [fades]);
  const question = history ? undefined : questionOf(d, prefs.voiceHistory ? (prefs.voiceHistoryShortcut && accelLabel(prefs.voiceHistoryShortcut)) : undefined);
  const asks = Boolean(question || history) && there;
  const talking = Boolean(words) && !resting && !news;
  const open = !asks && (talking || Boolean(news));
  const [wide, setWide] = useState({ words: 0, news: 0 });
  const [tall, setTall] = useState(OPEN);
  const [listTall, setListTall] = useState(LIST.height);
  const line = news ? wide.news : wide.words;
  const width = asks ? (history ? LIST.width : CARD) : !there ? ROUND : said ? (open ? MARK + line : ROUND) : open ? Math.max(BARS.width, line + SIDES) : BARS.width;
  const height = asks ? (history ? Math.min(LIST.height, listTall) : tall) : !there || said ? ROUND : open ? OPEN : BARS.height;
  const style = { '--pill-scale': pillScale(look), '--pill-corner': `${CORNERS[look.form].plain}px` } as CSSProperties;
  return (
    <div
      className={cx(s.stage, boxed && s.boxed, there && s.there, Boolean(said) && s.done, open && s.open, asks && s.asks, Boolean(shaping) && !said && s.shaping)}
      style={style}
      data-side={look.side}
      data-align={look.align}
      data-enter={look.enter}
      data-color={look.color}
      role="status"
    >
      <div className={s.shell} style={{ width, height }}>
        <PillShape shoulders={open && !said && width >= curvesFrom(CORNERS[look.form])} corners={CORNERS[look.form]} />
        <div className={s.inside}>
        <div className={s.lead}>
          <VoicePill levels={levels} listening={d.kind === 'listening'} motion={look.motion} color={look.color === 'paper' ? '#1c1c1f' : '#fff'} {...(s.bars ? { className: s.bars } : {})} />
          <span className={s.mark} aria-hidden="true">
            <Icon name={said ? MARKS[said.kind] : 'check'} size={16} />
          </span>
        </div>
        <div className={s.after}>
          <Teleprompter key={`w${there}`} text={kept.current.words} away={!talking || asks} onWidth={(w) => setWide((x) => (x.words === w ? x : { ...x, words: w }))} />
          <Teleprompter key={`n${Boolean(said)}`} text={kept.current.news} quiet fromStart={Boolean(said)} away={!news || asks} onWidth={(w) => setWide((x) => (x.news === w ? x : { ...x, news: w }))} />
        </div>
        {question ? <Asks question={question} onAnswer={onAnswer} onTall={setTall} /> : null}
        {history || fades ? (
          <div key="list" className={cx(s.list, !history && s.fades)} inert={!history}>
            {(history ?? lastList.current)?.(setListTall)}
          </div>
        ) : null}
        </div>
      </div>
    </div>
  );
}

/** What it asks: what became of what you said, or the language you speak. */
function Asks({ question, onAnswer, onTall }: { readonly question: Question; readonly onAnswer: (answer: DictationAnswer) => void; readonly onTall: (height: number) => void }) {
  // Its height follows the words, which may still come in.
  const card = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      const watch = new ResizeObserver(() => onTall(el.offsetHeight));
      onTall(el.offsetHeight);
      watch.observe(el);
      return () => watch.disconnect();
    },
    [onTall],
  );
  return (
    <div ref={card} className={s.keep} role="group" aria-label={question.title}>
      <strong className={cx(s.ask, question.busy && s.busy)}>{question.title}</strong>
      <p className={s.what}>{question.text}</p>
      <div className={s.answers}>
        {question.choices.map((c) => (
          <button key={c.answer} type="button" className={c.main ? s.copy : s.drop} onClick={() => onAnswer(c.answer)}>
            {c.answer === 'history' ? <Icon name="clock" size={13} /> : null}
            {c.label} {c.keys ? <kbd>{c.keys}</kbd> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
