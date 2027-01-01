import { type CSSProperties, type PointerEvent as ReactPointerEvent, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CallView } from '@beluga/shared/calls.js';
import { Icon } from '../components/Icon.js';
import { cx, personColor } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { useMyAgentName } from '../lib/agent-words.js';
import { AskBox, type Region } from './AskClaude.js';
import { type Ink, MAX_POINTS, NO_INK, applyInk, boxPoints, draw, hasInk, holdSketch, pictureBox, releaseSketch, sketchBox, tidyInk } from './ink.js';
import { PointerMark, ownTag } from './PointerMark.js';
import { Pointers } from './Pointers.js';
import type { StageTool } from './StageTools.js';
import { useCallEngine, useCallLive } from './use-call.js';
import c from './call.module.css';

/** How often a growing stroke is sent (the data channel takes far more; the eye doesn't). */
const SEND_MS = 33;
/** How often your pointer is sent: every frame of a 60 Hz display, so it glides on the others' screens. */
const POINTER_MS = 15;
/** Moving less than this (a fraction of the picture) between press and release is a click, not a drag. */
const CLICK = 0.012;

const clamp = (v: number): number => Math.min(1, Math.max(0, v));

interface Press {
  readonly x: number;
  readonly y: number;
  moved: boolean;
  /** Drawing a box (the Box tool, or Shift held as you pressed). */
  readonly box: boolean;
}

export interface StageProps {
  readonly call: CallView;
  /** What your mouse does on it (StageTools.tsx); `look`: nothing, and nobody sees it. */
  readonly tool: StageTool;
  /** It's the big picture: small, it's only a picture. */
  readonly active: boolean;
  /** Esc with nothing half asked: drop the tool, or leave full screen. */
  readonly onEscape: () => void;
}

/**
 * A shared screen in the call (BLG-706, BLG-1988), with everyone's marks on it. Your mouse does
 * what the tool you picked says: nothing at first (just looking, nobody sees it); Point shows it to
 * everyone as an arrow with your picture and name, a click making a ripple; Draw and Box leave a
 * mark there (Shift draws a box with Draw too). What you draw in one go is one sketch: it's on the
 * sharer's own screen too, makes way for the next one, and dissolves when left alone. Beside yours,
 * Ask your agent about it: the part it covers goes in the chat as a picture.
 */
export const Stage = memo(function Stage({ call, tool, active, onEscape }: StageProps) {
  const engine = useCallEngine();
  const live = useCallLive();
  const me = useApp((st) => st.network.self?.peerId ?? '');
  const stage = live.stage;
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState<Ink>(NO_INK);
  const inkRef = useRef(ink);
  inkRef.current = ink;
  const [size, setSize] = useState({ w: 0, h: 0, vw: 0, vh: 0 });
  const [asking, setAsking] = useState<Region | undefined>();
  /** Everyone sees your mouse while you hold a tool. */
  const pointing = active && tool !== 'look';
  /** Your own mark, moved straight under your mouse (no React on each move). */
  const mineMark = useRef<HTMLDivElement | null>(null);
  /** Its name opens as you move or click and folds as you rest, as the others see it (BLG-912). */
  const [mineTag] = useState(() => ownTag(() => mineMark.current));
  useEffect(() => () => mineTag.stop(), [mineTag]);
  const press = useRef<Press | undefined>(undefined);
  const stroke = useRef<{ id: string; pts: number[]; sent: number } | undefined>(undefined);
  const lastSent = useRef(0);
  const sharer = call.people.find((p) => p.peerId === stage?.by);
  // macOS put the sharer's overlay in the picture: the pointers are in it already (BLG-743), so none drawn over it here.
  const pointersInPicture = Boolean(stage && live.overlayBy === stage.by);
  const color = personColor(me);
  const agent = useMyAgentName();

  // The picture.
  useEffect(() => {
    const v = video.current;
    if (!v || !stage) return;
    v.srcObject = stage.stream;
    void v.play().catch(() => undefined);
    const sized = (): void => setSize((s) => ({ ...s, vw: v.videoWidth, vh: v.videoHeight }));
    v.addEventListener('resize', sized);
    v.addEventListener('loadedmetadata', sized);
    return () => {
      v.removeEventListener('resize', sized);
      v.removeEventListener('loadedmetadata', sized);
    };
  }, [stage?.stream]);

  // The box it's drawn in.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setSize((s) => ({ ...s, w: e.contentRect.width, h: e.contentRect.height })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Everyone's marks and ink, as they come (pointers glide on their own layer, Pointers.tsx).
  useEffect(() => engine.onStage((m) => m.k !== 'laser' && setInk((i) => applyInk(i, m, performance.now()))), [engine]);

  // Asking about your sketch keeps it up (and the picture sent has it); done, it dissolves as usual.
  const ask = (r: Region): void => {
    setInk((i) => holdSketch(i, me));
    setAsking(r);
  };
  const unask = (): void => {
    setInk((i) => releaseSketch(i, performance.now()));
    setAsking(undefined);
  };

  const box = useMemo(() => pictureBox(size.w, size.h, size.vw, size.vh), [size]);

  // Drawn once for what stays (kept marks), and on every frame while something fades or moves.
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (!el || !g) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.w * dpr);
    el.height = Math.round(size.h * dpr);
    draw(g, ink, box, performance.now(), personColor, dpr);
    if (!hasInk(ink)) return;
    let raf = 0;
    const tick = (): void => {
      const now = performance.now();
      const tidy = tidyInk(inkRef.current, now);
      if (tidy !== inkRef.current) setInk(tidy);
      draw(g, tidy, box, now, personColor, dpr);
      if (hasInk(tidy)) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [ink, box, size.w, size.h]);

  // The tool put away (or the picture made small): your pointer goes from their screens.
  useEffect(() => {
    if (!pointing) return;
    return () => engine.pointerSend({ k: 'laser', by: me, x: -1, y: -1 });
  }, [pointing, engine, me]);

  // Esc drops a half-asked question first, then the tool, then full screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (asking) unask();
      else onEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [asking, onEscape]);

  if (!stage) return null;

  const fraction = (e: ReactPointerEvent): [number, number] => {
    const r = frame.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left - box.x) / box.w), clamp((e.clientY - r.top - box.y) / box.h)];
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !pointing) return;
    const [x, y] = fraction(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (asking || inkRef.current.hold) unask();
    press.current = { x, y, moved: false, box: tool === 'box' || e.shiftKey };
    if (tool !== 'point') stroke.current = { id: `${me.slice(0, 6)}-${Date.now().toString(36)}`, pts: [x, y], sent: 0 };
  };
  const placeMine = (e: ReactPointerEvent): void => {
    const el = mineMark.current;
    if (!el) return;
    const r = frame.current!.getBoundingClientRect();
    el.style.transform = `translate3d(${e.clientX - r.left}px, ${e.clientY - r.top}px, 0)`;
    el.style.opacity = '1';
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!pointing) return;
    const [x, y] = fraction(e);
    const now = performance.now();
    placeMine(e);
    mineTag.moved(x, y);
    if (now - lastSent.current > POINTER_MS) {
      lastSent.current = now;
      engine.pointerSend({ k: 'laser', by: me, x, y });
    }
    const p = press.current;
    if (!p) return;
    if (!p.moved && Math.hypot(x - p.x, y - p.y) > CLICK) p.moved = true;
    const s = stroke.current;
    if (!p.moved || !s) return;
    if (p.box) s.pts = boxPoints(p.x, p.y, x, y);
    else if (s.pts.length < MAX_POINTS) s.pts.push(x, y);
    if (now - s.sent > SEND_MS) {
      s.sent = now;
      engine.stageSend({ k: 'ink', by: me, id: s.id, color, pts: [...s.pts] });
    }
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    const s = stroke.current;
    press.current = undefined;
    stroke.current = undefined;
    if (!p) return;
    if (p.moved && s) {
      if (p.box) {
        const [x, y] = fraction(e);
        s.pts = boxPoints(p.x, p.y, x, y);
      }
      engine.stageSend({ k: 'ink', by: me, id: s.id, color, pts: s.pts, done: true });
      return;
    }
    // A click: a ripple there, for everyone.
    const [x, y] = fraction(e);
    engine.stageSend({ k: 'ping', by: me, x, y });
    mineTag.clicked(x, y);
  };
  const onLeave = (): void => {
    if (mineMark.current) mineMark.current.style.opacity = '0';
    if (!press.current && pointing) engine.pointerSend({ k: 'laser', by: me, x: -1, y: -1 });
  };

  const styleOf = (r: Region): CSSProperties => ({ left: box.x + r.x * box.w, top: box.y + r.y * box.h, width: r.w * box.w, height: r.h * box.h });
  // Your sketch, while it's up: Ask beside it, about the part it covers.
  const mine = ink.strokes.some((x) => x.by === me) ? sketchBox(ink.strokes, me) : undefined;
  const sketch: Region | undefined = mine ? { x: mine[0], y: mine[1], w: mine[2], h: mine[3] } : undefined;
  const ownMark = tool === 'point' && active && !pointersInPicture;

  return (
    <section
      ref={frame}
      className={cx(c.stageFrame, pointing && c.stageMarking, ownMark && c.stageOwnPointer)}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={onLeave}
      aria-label={sharer?.me ? 'Your shared screen' : `${sharer?.name ?? 'Their'}’s screen`}
    >
      <video ref={video} className={c.stageVideo} autoPlay playsInline muted />
      <canvas ref={canvas} className={c.stageInk} style={{ width: size.w, height: size.h }} aria-hidden="true" />
      {pointersInPicture || !active ? null : <Pointers people={call.people} me={me} box={box} />}
      {/* Yours, as the others see it, right under your mouse (it stands in for the arrow there). */}
      {ownMark ? (
        <div className={c.pointers} aria-hidden="true">
          <PointerMark by={me} name="You" style={{ opacity: 0 }} nodeRef={(el) => (mineMark.current = el)} />
        </div>
      ) : null}
      {active && sketch && !asking && !press.current ? (
        <AskPill
          at={styleOf(sketch)}
          frame={size}
          agent={agent}
          ask={() => ask(sketch)}
          // Pointing at Ask keeps the sketch up: it doesn't dissolve while you reach for it.
          hold={(on) => setInk((i) => (on ? holdSketch(i, me) : releaseSketch(i, performance.now())))}
        />
      ) : null}
      {active && asking ? (
        <>
          <div className={cx(c.region, c.regionChosen)} style={styleOf(asking)} aria-hidden="true" />
          <AskBox call={call} region={asking} anchor={styleOf(asking)} video={video.current} ink={ink} sharer={sharer?.me ? 'your' : `${sharer?.name ?? 'their'}’s`} done={unask} />
        </>
      ) : null}
    </section>
  );
});

/** Beside your sketch while it's up: ask your agent about the part it covers. */
function AskPill({ at, frame, agent, ask, hold }: { at: CSSProperties; frame: { w: number; h: number }; agent: string; ask: () => void; hold: (on: boolean) => void }) {
  const right = Number(at.left ?? 0) + Number(at.width ?? 0);
  const top = Number(at.top ?? 0);
  const style: CSSProperties = { left: Math.min(Math.max(8, right + 8), frame.w - 150), top: Math.min(Math.max(8, top - 6), frame.h - 40) };
  return (
    <button type="button" className={c.askPill} style={style} onPointerDown={(e) => e.stopPropagation()} onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)} onClick={ask}>
      <Icon name="sparkles" size={12} />
      Ask {agent}
    </button>
  );
}
