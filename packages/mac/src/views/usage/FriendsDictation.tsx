import { Fragment, useMemo, useRef, useState } from 'react';
import type { StatRange } from '@beluga/shared/stats.js';
import { Button, cx, personColor } from '../../components/ui.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { type Dictated, type WaveStep, boardRangeOf, dictationBoard, dictationWave, wavePath } from './dictation-model.js';
import { STANDINGS_SHOWN, hasFriends, shortList, someNames } from './leaderboard-model.js';
import { said } from './pace-parts.js';
import type { GotBoard } from './use-leaderboard.js';
import s from './pace.module.css';

const DURING: Readonly<Record<StatRange, string>> = { week: 'this week', month: 'this month', year: 'this year', all: 'in the last year' };
const MINUTE = 60_000;
/** The wave's box: it stretches to the row, so only its proportions count. */
const WAVE = { width: 1000, height: 100 } as const;

/** The strong middle of a wave, as a part of its height. */
const CORE = 0.5;

const timeOf = (ms: number): string => (ms <= 0 ? 'None yet' : ms < MINUTE ? 'Under 1 min' : said(ms));
const dayWords = (key: string): string => new Date(`${key}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
const stepWords = ({ from, to }: WaveStep): string => (from === to ? dayWords(from) : `${dayWords(from)} – ${dayWords(to)}`);

interface Spoken extends Dictated {
  readonly place: number;
  readonly wave: readonly WaveStep[];
}

/** One person: their place, who, when they spoke as a voice wave in their avatar's colour, and how long (on the day you point at, while you do). */
function Speaker({ row: { person, ms, place, wave }, top, at }: { readonly row: Spoken; readonly top: number; readonly at: number | undefined }) {
  const name = person.me ? 'You' : person.name;
  const path = useMemo(() => wavePath(wave, top, WAVE.width, WAVE.height), [wave, top]);
  const core = useMemo(() => wavePath(wave, top / CORE, WAVE.width, WAVE.height), [wave, top]);
  const then = at === undefined ? undefined : wave[at]?.ms;
  return (
    <li className={cx(s.speaker, person.me && s.speakerMe)} style={{ '--person': personColor(person.peerId) } as React.CSSProperties} aria-label={`${name}: ${timeOf(ms)}`}>
      <span className={s.place} aria-hidden>
        {ms > 0 ? place : null}
      </span>
      <PersonAvatar name={person.name} id={person.peerId} size={32} />
      <span className={s.personName} title={name}>
        {name}
      </span>
      <span className={s.wave} data-wave aria-hidden>
        <svg viewBox={`0 0 ${WAVE.width} ${WAVE.height}`} preserveAspectRatio="none">
          <path className={s.breath} d={path} />
          <path className={s.voice} d={core} />
        </svg>
      </span>
      <span className={cx(s.spokenFor, !(then ?? ms) && s.timeNone)}>{then === undefined ? timeOf(ms) : then > 0 ? timeOf(then) : '–'}</span>
    </li>
  );
}

/** Everyone, longest first. Pointing at the waves reads one day across all of them. */
function Speakers({ rows, during, total }: { readonly rows: readonly Spoken[]; readonly during: string; readonly total: number }) {
  const [all, setAll] = useState(false);
  const [at, setAt] = useState<number>();
  const list = useRef<HTMLUListElement>(null);
  const short = shortList(rows, STANDINGS_SHOWN);
  const shown = all ? rows : short.shown;
  const top = Math.max(...rows.flatMap((r) => r.wave.map((w) => w.ms)));
  const steps = rows[0]?.wave ?? [];
  const point = (e: React.PointerEvent): void => {
    const box = list.current?.querySelector('[data-wave]')?.getBoundingClientRect();
    const part = box ? (e.clientX - box.left) / box.width : -1;
    setAt(part >= 0 && part < 1 ? Math.floor(part * steps.length) : undefined);
  };
  const step = at === undefined ? undefined : steps[at];
  return (
    <>
      <div className={s.togetherHead}>
        <p className={s.lead}>{rows.length > 1 ? `You and your friends dictated ${during}` : `You dictated ${during}`}</p>
        <p className={s.sum}>{step ? stepWords(step) : rows.length > 1 && total >= MINUTE ? `${said(total)} together` : null}</p>
      </div>
      <ul
        ref={list}
        className={s.speakers}
        aria-label="Time dictated"
        onPointerMove={point}
        onPointerLeave={() => setAt(undefined)}
        style={at === undefined ? undefined : ({ '--at': (at + 0.5) / steps.length } as React.CSSProperties)}
        data-pointing={at === undefined ? undefined : ''}
      >
        {shown.map((row, i) => (
          <Fragment key={row.person.peerId}>
            {!all && short.gap && i === shown.length - 1 ? <li className={s.skipped} aria-hidden /> : null}
            <Speaker row={row} top={top} at={at} />
          </Fragment>
        ))}
      </ul>
      {short.hidden ? (
        <Button size="small" className={s.more} onClick={() => setAll(!all)}>
          {all ? 'Show Fewer' : `Show All ${rows.length}`}
        </Button>
      ) : null}
    </>
  );
}

/**
 * How long you and your friends dictated, in the typing and speaking card: each one's days as a voice
 * wave. It gives no points and isn't part of the leaderboard, though the minutes come the same way
 * (core/leaderboard). With no friends it isn't here: the leaderboard already says to add some.
 */
export function FriendsDictation({ got: { view, at }, range }: { readonly got: GotBoard; /** The stats' range: the whole card is about the same days. */ readonly range: StatRange }) {
  const board = useMemo(() => {
    if (!view || !hasFriends(view)) return undefined;
    const days = boardRangeOf(range);
    const { rows, unknown } = dictationBoard(view, days, at);
    return { unknown, total: rows.reduce((sum, r) => sum + r.ms, 0), rows: rows.map((r, i): Spoken => ({ ...r, place: i + 1, wave: dictationWave(r.person.dictation, days, at) })) };
  }, [view, range, at]);
  if (!board) return null;
  const { rows, unknown, total } = board;
  const during = DURING[range];
  return (
    <section className={s.together} aria-label="Dictation">
      {total > 0 ? (
        <Speakers key={range} rows={rows} during={during} total={total} />
      ) : (
        <>
          <p className={s.lead}>Dictation with friends</p>
          <p className={s.quiet}>{rows.length > 1 ? 'Nobody has' : 'You haven’t'} dictated {during} yet.</p>
        </>
      )}
      <p className={cx(s.note, s.foot)}>
        Friends share only the time, never the words.
        {unknown.length ? ` Minutes from ${someNames(unknown)} come once their Beluga is up to date and you’re both online.` : null}
      </p>
    </section>
  );
}
