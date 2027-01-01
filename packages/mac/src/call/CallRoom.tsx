import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../components/ui.js';
import { ResizeHandle } from '../layout/panel/ResizeHandle.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { CallArea } from './CallArea.js';
import { CallStrip } from './CallStrip.js';
import { NotesBox, NotesReaderFor } from './NotesBox.js';
import { CHAT_WIDTH, callHeightIn, chatWidthIn, sideBySide } from './arrange.js';
import { useArrangement } from './arrange-store.js';
import { useCallEngine, useCallLive, useCallPlace, useConversationCall } from './use-call.js';
import { useApp } from '../lib/beluga.js';
import c from './call.module.css';
import s from './callarea.module.css';

/** The call above the chat: its part of the height until you drag the line (faces alone, or a screen). */
const FACES_PART = 0.34;
const SCREEN_PART = 0.55;
/** An arrow key on the line moves it this far (px). */
const LINE_STEP = 24;

/**
 * A conversation with its call (BLG-706): the strip on top, then the call's pictures and the same
 * chat, with a line between them to drag (BLG-1987). Someone's shared screen sits beside the chat,
 * cameras alone (or any of it in a narrow window) above it. The chat is the same element either
 * way (never drawn again), so where you were reading and what you were typing stay put.
 */
export function CallRoom({ id, children }: { id: string; children: ReactNode }) {
  const call = useConversationCall(id);
  const live = useCallLive();
  // The room's chat has no timeline of its own for them: its latest call's notes sit on top, folded.
  const roomNotes = useApp((st) => (id === 'room' ? st.network.callNotes?.room?.at(-1) : undefined));
  const place = useCallPlace(id);
  const engine = useCallEngine();
  const prefs = usePrefs();
  const arr = useArrangement(call?.id);
  const mineHere = call?.mine === 'in' && live.conversation === id;
  const pictures = mineHere && (Boolean(live.stage) || Object.keys(live.cameras).length > 0 || live.theater);

  // Tell the others how you show their cameras (BLG-717), so each sends you its picture at that size.
  const [big, setBig] = useState('');
  const onBig = useCallback((cameras: string) => setBig(cameras), []);
  useEffect(() => {
    if (!mineHere) return;
    engine.setCameraView(big ? big.split(',') : [], true);
  }, [engine, mineHere, big]);
  useEffect(() => {
    if (!mineHere) return;
    return () => {
      engine.setCameraView([], false);
      // Nothing left to fill the display with.
      if (engine.get().theater) void engine.setTheater(false);
    };
  }, [engine, mineHere]);

  /**
   * The pictures live in an element of their own that moves: in the conversation, or, in full
   * screen, on the page itself. The conversation's pane is a layer under the sidebar and the
   * panel, so nothing in it can cover them. Moving it keeps every picture as it is.
   */
  const [host] = useState(() => {
    const el = document.createElement('div');
    el.className = s.host!;
    return el;
  });
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pictures) return;
    (live.theater ? document.body : slot.current)?.append(host);
    // A video stops when it's moved on the page.
    for (const v of host.querySelectorAll('video')) void v.play().catch(() => undefined);
    return () => host.remove();
  }, [host, pictures, live.theater]);

  // The line between the call and the chat.
  const split = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = split.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setRoom({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** Where the line is while you drag it (kept once you let go). */
  const [held, setHeld] = useState<number | undefined>();
  const beside = pictures && Boolean(live.stage) && sideBySide(room.w);
  const hidden = pictures && Boolean(live.stage) && arr.chatHidden;
  const chatW = chatWidthIn(beside && held !== undefined ? held : (prefs.callChatWidth ?? CHAT_WIDTH), room.w);
  const part = (live.stage ? prefs.callScreenPart : prefs.callFacesPart) ?? (live.stage ? SCREEN_PART : FACES_PART);
  const callH = callHeightIn(!beside && held !== undefined ? held : part * room.h, room.h);
  const keep = (v: number): void => setPrefs(beside ? { callChatWidth: chatWidthIn(v, room.w) } : live.stage ? { callScreenPart: callHeightIn(v, room.h) / room.h } : { callFacesPart: callHeightIn(v, room.h) / room.h });
  const onLine = (pos: number): void => {
    const r = split.current?.getBoundingClientRect();
    if (r) setHeld(beside ? r.right - pos : pos - r.top);
  };

  return (
    <div className={c.room}>
      {call ? <CallStrip id={id} /> : null}
      <div className={c.roomBody}>
        <div ref={split} className={cx(s.split, !beside && s.splitTop)}>
          {pictures && call ? (
            <div ref={slot} className={s.callSide} style={beside || hidden ? { flex: 1 } : { flex: `0 0 ${callH}px` }}>
              {createPortal(<CallArea call={call} onBig={onBig} />, host)}
            </div>
          ) : null}
          {pictures && !hidden ? (
            <ResizeHandle
              axis={beside ? 'x' : 'y'}
              label="Resize the call and the chat"
              className={s.line}
              onMove={onLine}
              onEnd={() => {
                if (held !== undefined) keep(held);
                setHeld(undefined);
              }}
              onReset={() => setPrefs({ callChatWidth: undefined, callScreenPart: undefined, callFacesPart: undefined })}
              // ← gives the chat beside it more room, ↑ the chat below.
              onStep={(dir) => keep(beside ? chatW + dir * LINE_STEP : callH - dir * LINE_STEP)}
            />
          ) : null}
          <div className={cx(s.chat, hidden && s.chatAway)} style={beside || hidden ? { flex: `0 0 ${chatW}px`, width: chatW, ...(hidden ? { height: room.h } : {}) } : undefined}>
            {roomNotes && !call ? <NotesBox notes={roomNotes} place="the room" /> : null}
            {children}
          </div>
        </div>
        {/* A call's notes open beside the chat (BLG-715): long calls read like the chat, with search and a timeline. */}
        <NotesReaderFor conversation={id} place={place} />
      </div>
    </div>
  );
}
