import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { useEffect, useRef, useState } from 'react';
import { connect, inApp } from '../lib/boot.js';
import { FOLLOW, type Followed } from '../lib/dictation-away.js';
import { HOLD_MS } from '../lib/dictation-model.js';
import { answerDictation, askAbout, cancelDictation, dictateThrough, dictationNote, dictateTo, finishDictation, getDictation, heardSpeech, startDictation, stopDictation, useDictation } from '../lib/dictation.js';
import { type DictationAnswer, questionOf } from '../lib/dictation-question.js';
import { getPrefs } from '../lib/prefs.js';
import { HISTORY_ID } from '../lib/dictation-history.js';
import { HistoryCard, type HistoryKey } from './HistoryCard.js';
import { type Said, PillView } from './PillView.js';
import { LEAVES_MS, SAYS_MS } from './pill-times.js';
import { openShaper, type Shaper } from './shaper.js';
import { useFollowed } from './use-followed.js';
import { actionReady, type VoiceAction } from './voice-actions.js';

/**
 * Speaking into any app (BLG-1780): the talk shortcut shows this pill over what you're doing, with
 * your last words gliding by in it (Teleprompter.tsx). Hold and talk, let go; or tap, talk, then Return or the
 * shortcut again. Esc stops it and asks: copy what you said, or let it go (lib/dictation-question.ts has all it asks). The words go where you were typing (src-tauri/src/voice_pill.rs pastes them), or wait on
 * the clipboard when they can't.
 *
 * It listens itself, in its own window: Beluga's window may be hidden, and nothing about your
 * voice has to cross windows to be drawn. The one exception: a dictation that began in Beluga's
 * window and that you left (lib/dictation-away.ts) is only shown here, as that window tells it.
 *
 * A talk shortcut of your own (BLG-1836) puts what you said through its prompt first. The words go
 * where you were when you stopped speaking; if you've moved on by then, they wait on the clipboard.
 * Mouse clicks pass through it (but not while it asks), and it never takes the keyboard.
 *
 * With the history on (Settings › Voice), its shortcut or History on what esc asks opens your past
 * dictations here (HistoryCard.tsx): a click on one puts it where you're typing.
 */

/** `down:<id>`: with one of your own shortcuts. */
type Key = 'down' | `down:${string}` | 'up' | 'escape' | 'enter' | `list:${HistoryKey}`;
type Pasted = 'pasted' | 'unsure' | 'copied' | 'moved';
const PASTED: Readonly<Record<Exclude<Pasted, 'pasted'>, string>> = {
  unsure: 'Not there? It’s on the clipboard',
  copied: 'Couldn’t paste here. It’s on the clipboard',
  moved: 'You moved, so it’s on the clipboard',
};
/** Beluga stays connected this long after, for the next time. */
const CONNECTED_MS = 10 * 60_000;

const native = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => (await import('@tauri-apps/api/core')).invoke<T>(command, args);

/** What the page says about its keys, one after another: two at once could arrive the other way round, and Return would be let go while it listens. */
let keysTurn: Promise<unknown> = Promise.resolve();
const inTurn = (command: string, args?: Record<string, unknown>): void => void (keysTurn = keysTurn.then(() => native(command, args)).catch(() => undefined));

let link: Promise<SocketClient> | undefined;
let unlink: ReturnType<typeof setTimeout> | undefined;
function reach(): Promise<SocketClient> {
  clearTimeout(unlink);
  unlink = setTimeout(() => {
    void link?.then((c) => c.close()).catch(() => undefined);
    link = undefined;
  }, CONNECTED_MS);
  link ??= connect({}).then(
    (c) => {
      c.onClose(() => (link = undefined));
      dictateThrough(c);
      return c;
    },
    (e: unknown) => {
      link = undefined;
      throw e;
    },
  );
  return link;
}

export function VoicePillWindow() {
  const d = useDictation();
  const [said, setSaid] = useState<Said | undefined>();
  const followed = useFollowed();
  const [there, setThere] = useState(false);
  const downAt = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Esc stopped it: with nothing to ask about, it leaves. */
  const stopping = useRef(false);

  /** Your own shortcut it began with, its model, and what you said while that works on it. */
  const action = useRef<VoiceAction | undefined>(undefined);
  const shaper = useRef<Shaper | undefined>(undefined);
  const atWork = useRef<string | undefined>(undefined);
  const marked = useRef<Promise<unknown>>(Promise.resolve());
  const [shaping, setShaping] = useState<string | undefined>();

  /** Its last word, then away. */
  const leave = (after: number): void => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => {
      setThere(false);
      leaving.current = setTimeout(() => {
        setSaid(undefined);
        if (getDictation().kind === 'off') inTurn('voice_pill_hide');
      }, LEAVES_MS);
    }, after);
  };

  /** Beluga's window asks, and only shows it here: it hears your answer. */
  const asksThere = useRef(false);
  const copy = (): void => {
    const now = getDictation();
    if (now.kind !== 'kept' && now.kind !== 'failed') return;
    stopping.current = false;
    cancelDictation();
    copyWords(now.words);
  };
  const copyWords = (text: string): void =>
    void native('voice_pill_copy', { text }).then(
      () => {
        setSaid({ kind: 'copied', text: 'Copied' });
        leave(1_100);
      },
      () => {
        setSaid({ kind: 'error', text: 'Couldn’t copy that' });
        leave(SAYS_MS.error);
      },
    );
  /** Your past dictations show. */
  const listed = useRef(false);
  const [list, setList] = useState(false);
  /** The list hears its keys here. */
  const listKeys = useRef<((k: HistoryKey) => void) | undefined>(undefined);
  const shutList = (): void => {
    listed.current = false;
    setList(false);
  };
  const openList = (): void => {
    if (!getPrefs().voiceHistory) return leave(0);
    clearTimeout(leaving.current);
    stopping.current = false;
    // What it asked about is in the list: let go here, or in the window that asks.
    if (asksThere.current) void native('voice_pill_answer', { answer: 'drop' });
    else if (getDictation().kind === 'kept') cancelDictation();
    listed.current = true;
    setList(true);
    setSaid(undefined);
    setThere(true);
    void native('voice_pill_history');
  };
  /** The history's shortcut: shows it, or puts it away. Not while you speak, or while it's written down. */
  const listKey = (): void => {
    if (listed.current) return (shutList(), leave(0));
    const now = getDictation().kind;
    if (now === 'kept' || asksThere.current || (now === 'off' && atWork.current === undefined && !followed.going.current)) openList();
  };
  const paste = (text: string, whereYouWere: boolean, again = false): void =>
    void native<Pasted>('voice_pill_paste', { text, marked: whereYouWere }).then(
      (how) => {
        const instead = how === 'pasted' && !again ? dictationNote() : undefined;
        const last: Said = instead ? { kind: 'instead', text: instead } : { kind: how, text: how === 'pasted' ? text : PASTED[how] };
        setSaid(last);
        leave(SAYS_MS[last.kind]);
      },
      () => {
        setSaid({ kind: 'error', text: 'Couldn’t put it there or on the clipboard' });
        leave(SAYS_MS.error);
      },
    );
  const answer = (its: DictationAnswer): void => {
    if (its === 'history') return openList();
    if (asksThere.current) return void native('voice_pill_answer', { answer: its });
    if (its === 'copy') return copy();
    if (its === 'drop') {
      cancelDictation();
      return leave(0);
    }
    // It goes on: esc before now isn't why it ends.
    stopping.current = false;
    answerDictation(its, reach());
  };

  useEffect(() => {
    if (!inApp()) return;
    const shapeThenPaste = async (words: string, its: VoiceAction, by: Shaper): Promise<void> => {
      atWork.current = words;
      setShaping(`${its.name || 'Working on it'}…`);
      const text = await by.shape(words).catch(() => undefined);
      await marked.current;
      // Esc meanwhile: its answer isn't wanted any more.
      if (shaper.current !== by || atWork.current === undefined) return;
      atWork.current = undefined;
      shaper.current = undefined;
      setShaping(undefined);
      if (text !== undefined) return paste(text, true);
      const kept = await native('voice_pill_copy', { text: words }).then(() => true, () => false);
      setSaid({ kind: 'error', text: kept ? 'No answer. What you said is on the clipboard' : 'No answer, and couldn’t copy what you said' });
      leave(SAYS_MS.error);
    };
    dictateTo((words) => {
      const its = action.current;
      if (its && shaper.current) void shapeThenPaste(words, its, shaper.current);
      else paste(words, false);
    });
    const begin = (id: string | undefined): void => {
      shaper.current?.cancel();
      shaper.current = undefined;
      const its = id === undefined ? undefined : getPrefs().voiceActions.find((a) => a.id === id && actionReady(a));
      action.current = its;
      downAt.current = Date.now();
      stopping.current = false;
      clearTimeout(leaving.current);
      setSaid(undefined);
      setThere(true);
      const here = reach();
      void startDictation(undefined, here, its?.language || undefined);
      if (its) shaper.current = openShaper(its, () => here);
    };
    const key = (k: Key): void => {
      if (k === `down:${HISTORY_ID}`) return listKey();
      if (listed.current) {
        if (k === 'up') return;
        if (k === 'enter') return listKeys.current?.('paste');
        if (k === 'escape' && listKeys.current) return listKeys.current('escape');
        if (k.startsWith('list:')) return listKeys.current?.(k.slice('list:'.length) as HistoryKey);
        shutList();
        if (k === 'escape') return leave(0);
        // A talk shortcut: you speak instead.
      }
      // Let go of after the list closed.
      if (k.startsWith('list:')) return;
      const now = getDictation();
      if (atWork.current !== undefined) {
        // A model works on it: only esc says anything now, and what you said is asked about.
        if (k !== 'escape') return;
        const words = atWork.current;
        atWork.current = undefined;
        shaper.current?.cancel();
        shaper.current = undefined;
        setShaping(undefined);
        return askAbout(words);
      }
      if (k === 'escape') {
        stopping.current = true;
        stopDictation();
        if (getDictation().kind === 'off') leave(0);
        return;
      }
      if (k === 'enter') {
        downAt.current = 0;
        if (now.kind === 'kept') return copy();
        if (now.kind === 'failed') return answer('retry');
        // Also what you said while it still got ready.
        if (now.kind === 'listening' || (now.kind === 'getting' && heardSpeech())) void finishDictation({ send: false });
        return;
      }
      if (k !== 'up') {
        if (now.kind === 'listening') {
          downAt.current = 0;
          return void finishDictation({ send: false });
        }
        if (now.kind === 'failed') return answer('retry');
        if (now.kind === 'writing' || now.kind === 'kept' || now.kind === 'language') return;
        if (now.kind === 'getting') {
          cancelDictation();
          return leave(0);
        }
        return begin(k.startsWith('down:') ? k.slice('down:'.length) : undefined);
      }
      const held = downAt.current > 0 && Date.now() - downAt.current >= HOLD_MS;
      downAt.current = 0;
      if (!held) return;
      if (now.kind === 'listening') void finishDictation({ send: false });
      else if (now.kind === 'getting') {
        cancelDictation();
        leave(0);
      }
    };
    const follow = (f: Followed): void => {
      // It listens itself: that one is over, or ends with this.
      if (getDictation().kind !== 'off' || atWork.current !== undefined) return;
      followed.hear(f);
      if (listed.current) {
        // What Beluga's window asked is over. A new one there shows in its place.
        if (!f.state || questionOf(f.state)) return;
        shutList();
      }
      clearTimeout(leaving.current);
      setSaid(f.said);
      if (f.state) setThere(true);
      else leave(f.said ? SAYS_MS[f.said.kind] : 0);
    };
    const offs: Array<() => void> = [];
    let gone = false;
    const letGo = (): void => {
      for (const off of offs.splice(0)) off();
    };
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      offs.push(await listen<Key>('voice-pill-key', ({ payload }) => key(payload), { target: 'voice-pill' }));
      offs.push(await listen<Followed>(FOLLOW, ({ payload }) => follow(payload), { target: 'voice-pill' }));
      if (gone) return letGo();
      // The press that made this window came before it could hear it.
      const first = await native<Key | null>('voice_pill_ready');
      if (first) key(first);
    });
    return () => {
      gone = true;
      letGo();
    };
  }, []);

  // Return is the pill's only while it gets ready, listens or asks: the app you're in has it back at once. Clicks reach it while it asks.
  const itAsks = d.kind === 'off' && Boolean(followed.state && questionOf(followed.state));
  asksThere.current = itAsks;
  const asks = Boolean(questionOf(d)) || list;
  const takesReturn = d.kind === 'kept' || d.kind === 'failed';
  // Getting ready too, or a quick Return is lost. Not for the minutes a model takes to come.
  const listening = d.kind === 'listening' || (d.kind === 'getting' && d.progress === 0);
  useEffect(() => {
    if (!inApp()) return;
    const say = (): void => inTurn('voice_pill_listening', { on: listening || takesReturn || list, asks: asks || itAsks, list });
    say();
    // Said again while it listens: the keyboard gets Return back by itself when this page stops saying so.
    const t = listening || list ? setInterval(say, 60_000) : undefined;
    return () => clearInterval(t);
  }, [listening, takesReturn, asks, itAsks, list]);

  // You stopped speaking: where you're typing now is where a model's answer goes. Nothing said: the model isn't needed.
  useEffect(() => {
    if (!inApp() || !shaper.current) return;
    if (d.kind === 'writing') marked.current = native('voice_pill_mark').catch(() => undefined);
    if ((d.kind !== 'off' && d.kind !== 'kept') || atWork.current !== undefined) return;
    shaper.current.cancel();
    shaper.current = undefined;
  }, [d.kind]);

  // Stopped, and there was nothing to ask about.
  useEffect(() => {
    if (d.kind !== 'off' || !stopping.current) return;
    stopping.current = false;
    leave(0);
  }, [d.kind]);

  // What went wrong shows on it, then it leaves.
  const error = d.kind === 'off' ? d.error : undefined;
  useEffect(() => {
    if (!error) return;
    setSaid({ kind: 'error', text: error });
    leave(SAYS_MS.error);
  }, [error]);

  const history = (onTall: (height: number) => void) => (
    <HistoryCard
      onTall={onTall}
      keys={listKeys}
      onPaste={(e) => {
        shutList();
        paste(e.text, false, true);
      }}
      onCopy={(e) => {
        shutList();
        copyWords(e.text);
      }}
      onClose={() => {
        shutList();
        leave(0);
      }}
      onSettings={() => {
        shutList();
        leave(0);
        void native('voice_pill_settings');
      }}
    />
  );
  return <PillView state={d.kind === 'off' ? (followed.state ?? d) : d} {...(d.kind === 'off' && followed.state ? { levels: followed.levels } : {})} there={there} said={said} shaping={shaping} onAnswer={answer} {...(list ? { history } : {})} />;
}
