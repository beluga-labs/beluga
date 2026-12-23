import type { Glyph } from '@beluga/shared/voice-glyphs.js';
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Kbd, Tip, cx } from '../components/ui.js';
import { accelLabel } from '../lib/dictation-model.js';
import { cancelDictation, dictatingInto, dictationWave, errorIn, finishDictation, gettingLine, type Phrase, toggleDictation, useDictation, warmDictation } from '../lib/dictation.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { useTyped } from '../voice/use-typed.js';
import { VoicePill } from '../voice/VoicePill.js';
import { useClock } from '../lib/window-active.js';
import s from './dictation.module.css';

/**
 * The composer's voice (BLG-145, BLG-162): the microphone beside Send, and over the box while it
 * listens a strip: your voice in the pill (voice/VoicePill.tsx) and the words flowing in under it,
 * while you keep talking. It opens, grows with the words and closes as one motion (Unfold), so the
 * message box under it glides and never jumps. No glow; still for reduced motion.
 */

const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function MicButton({ box }: { readonly box: React.RefObject<HTMLTextAreaElement | null> }) {
  const d = useDictation();
  const prefs = usePrefs();
  const here = dictatingInto(box.current);
  const listening = here && d.kind === 'listening';
  const busy = here && (d.kind === 'getting' || d.kind === 'writing');
  const ring = useRef<HTMLSpanElement>(null);
  /** The pointer rests on it: you may speak soon. */
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The ring breathes with your voice: read from the waveform each frame, not through React.
  useEffect(() => {
    if (!listening || reduced()) return;
    let raf = 0;
    let shown = 0;
    const tick = (): void => {
      const w = dictationWave();
      const level = w.length ? Math.max(...w.slice(-4).map((f) => f.level)) : 0;
      shown += (level - shown) * 0.25;
      ring.current?.style.setProperty('--level', shown.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [listening]);
  const keys = prefs.voiceShortcut ? accelLabel(prefs.voiceShortcut) : undefined;
  return (
    <Tip label={listening ? 'Write it in · esc throws it away' : busy ? (d.kind === 'writing' ? 'Writing down the last of it…' : 'Getting ready… click to stop') : `Speak instead of typing${keys ? ` · hold ${keys} to talk` : ''}`} {...(listening ? { keys: '↩' } : keys ? { keys } : {})}>
      <button
        type="button"
        className={cx(s.mic, listening && s.micOn, busy && s.micBusy)}
        aria-label={listening ? 'Write it in' : 'Speak instead of typing'}
        aria-pressed={listening}
        disabled={(d.kind === 'writing' && here) || (d.kind !== 'off' && !here)}
        onMouseDown={(e) => e.preventDefault()}
        onPointerEnter={() => (soon.current = setTimeout(warmDictation, 150))}
        onPointerLeave={() => clearTimeout(soon.current)}
        onClick={() => toggleDictation(box.current)}
      >
        <span ref={ring} className={s.ring} aria-hidden="true" />
        <span className={s.micFace}>{busy ? <span className={s.dots}><i /><i /><i /></span> : listening ? <span className={s.stopMark} /> : <Icon name="mic" size={14} />}</span>
      </button>
    </Tip>
  );
}

/** Claude's words as they come: letter by letter, each settling into place, as under the voice pill. */
function Letters({ text }: { readonly text: string }) {
  const letters = useTyped(text, reduced());
  const words: Array<{ id: number; letters: Glyph[] }> = [];
  for (const g of letters) {
    const last = words[words.length - 1];
    if (!last || /^\s/.test(g.text)) words.push({ id: g.id, letters: [g] });
    else last.letters.push(g);
  }
  return (
    <span>
      {words.map((w) => (
        <LetterWord key={w.id} letters={w.letters} />
      ))}
    </span>
  );
}
/** A word never breaks in its middle, and one that hasn't changed isn't drawn again. */
const LetterWord = memo(
  function LetterWord({ letters }: { readonly letters: readonly Glyph[] }) {
    const space = /^\s/.test(letters[0]!.text);
    return (
      <>
        {space ? ' ' : null}
        <span className={s.unbroken}>
          {(space ? letters.slice(1) : letters).map((g) => (
            <span key={g.id} className={s.letter}>
              {g.text}
            </span>
          ))}
        </span>
      </>
    );
  },
  (a, b) => a.letters.length === b.letters.length && a.letters.every((g, i) => g.id === b.letters[i]!.id),
);

/** The words so far: written phrases arrive word by word; one being written shimmers where it will go. */
function Transcript({ phrases, listening }: { readonly phrases: readonly Phrase[]; readonly listening: boolean }) {
  const last = useRef<HTMLDivElement>(null);
  // Long ones scroll inside: the newest words stay in view.
  useEffect(() => {
    last.current?.scrollTo({ top: last.current.scrollHeight, behavior: reduced() ? 'auto' : 'smooth' });
  }, [phrases]);
  if (!phrases.length) return listening ? <div className={s.transcript}><span className={s.hint}>Say it the way you’d tell a colleague. Pauses are fine.</span></div> : null;
  return (
    <div ref={last} className={s.transcript} aria-live="polite">
      {phrases.map((p) =>
        p.status === 'writing' ? (
          <span key={p.id} className={s.pending} aria-label="Being written down" />
        ) : p.status === 'failed' ? (
          <span key={p.id} className={s.missed} title="This part couldn’t be written down">…</span>
        ) : (
          p.live ? (
            <Letters key={p.id} text={p.text ?? ''} />
          ) : (
          <span key={p.id} className={s.phrase}>
            {(p.text ?? '').split(/(\s+)/).map((w, i) =>
              /^\s+$/.test(w) ? (
                w
              ) : (
                <span key={i} className={s.word} style={{ animationDelay: `${Math.min(i, 40) * 22}ms` }}>
                  {w}
                </span>
              ),
            )}{' '}
          </span>
          )
        ),
      )}
      {listening ? <span className={s.caret} aria-hidden="true" /> : null}
    </div>
  );
}

/** Its height follows what's in it, and what was in it stays while it closes. */
function Unfold({ children }: { readonly children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [kept, setKept] = useState<ReactNode>(null);
  const open = Boolean(children);
  const shown = children || kept;
  useEffect(() => {
    if (open) setKept(children);
  }, [children, open]);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!open || !el) return setHeight(0);
    const fit = (): void => setHeight(el.offsetHeight);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  if (!shown) return null;
  return (
    <div
      className={cx(s.unfold, open && s.unfolded)}
      style={{ height }}
      inert={!open}
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === 'height') setKept(null);
      }}
    >
      <div ref={inner}>{shown}</div>
    </div>
  );
}

/** Over the box while it listens, writes, or gets its model ready. */
export function DictationStrip({ box }: { readonly box: React.RefObject<HTMLTextAreaElement | null> }) {
  return <Unfold>{useStrip(box)}</Unfold>;
}

function useStrip(box: React.RefObject<HTMLTextAreaElement | null>): ReactNode {
  const d = useDictation();
  const prefs = usePrefs();
  const here = dictatingInto(box.current);
  const now = useClock(here && d.kind === 'listening', 500);
  if (d.kind === 'off') {
    const error = errorIn(box.current);
    if (!error) return null;
    return (
      <div className={cx(s.strip, s.error)} role="status">
        <div className={s.row}>
          <Icon name="mic" size={12} />
          <span className={s.text}>{error}</span>
        </div>
      </div>
    );
  }
  if (!here) return null;
  const listening = d.kind === 'listening';
  const getting = d.kind === 'getting';
  const secs = listening ? Math.max(0, Math.floor((now - d.since) / 1000)) : 0;
  const send = d.kind === 'writing' ? d.send : prefs.voiceSend;
  return (
    <div className={s.strip} role="status">
      <div className={s.bar}>
        <span className={s.time}>{listening ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : getting ? gettingLine(d) : send ? 'Sending when it’s written down' : 'Writing down the last of it'}</span>
        <VoicePill levels={dictationWave} listening={listening} />
        <span className={s.keys}>
          {listening ? (
            <>
              <button type="button" className={s.quiet} onMouseDown={(e) => e.preventDefault()} onClick={cancelDictation}>
                <Kbd>esc</Kbd> cancel
              </button>
              <button type="button" className={s.done} onMouseDown={(e) => e.preventDefault()} onClick={() => void finishDictation()}>
                {prefs.voiceSend ? 'Send' : 'Done'} <Kbd>↩</Kbd>
              </button>
            </>
          ) : getting ? (
            <button type="button" className={s.quiet} onClick={cancelDictation}>
              Cancel
            </button>
          ) : send ? null : (
            <span className={s.quiet}>
              <Kbd>{chordLabel('Cmd+Enter')}</Kbd> send it too
            </span>
          )}
        </span>
      </div>
      {getting && d.progress > 0 ? <div className={s.progress} style={{ ['--p' as string]: d.progress }} /> : null}
      {getting ? null : <Transcript phrases={d.phrases} listening={listening} />}
    </div>
  );
}
