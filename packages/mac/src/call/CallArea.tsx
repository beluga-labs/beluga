import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CallPersonView, CallView, ShareMode } from '@beluga/shared/calls.js';
import { callLength } from '@beluga/shared/calls.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Avatar, IconButton, Tip, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { AskCard } from './AskClaude.js';
import { CallControls } from './CallStrip.js';
import { namesOf } from './names.js';
import { CallChatPops } from './ChatPops.js';
import { Stage } from './Stage.js';
import { StageCoach, StageTools, type StageTool, toolForKey, toolWords, useCoach, useMarking } from './StageTools.js';
import { type Placed, type Rect, type TileKey, camOf, cellAt, inOrder, mainOf, peerOf, place, resizedSpot, spotAt, swapped } from './arrange.js';
import { arrange, useArrangement } from './arrange-store.js';
import { inApp } from '../lib/boot.js';
import { useCallEngine, useCallLive, useCallPlace, useSecond } from './use-call.js';
import s from './callarea.module.css';

/** Moving less than this (px) is a click. */
const DRAG_PX = 5;
/** Pictures glide to their new places this long (callarea.module.css has the same). */
const GLIDE_MS = 300;
/** Full screen: the bar steps aside after this long without the pointer moving. */
const BAR_IDLE_MS = 2_500;
/** Full screen: room the floating bar takes at the bottom. */
const BAR_ROOM = 76;
/** A camera at least this wide (px) is asked for big. */
const BIG_PX = 420;
/** Most cameras asked for big at once. */
const MOST_BIG = 4;
/** One press of an arrow key moves a picture this much of the room. */
const KEY_STEP = 0.1;

/** A camera's picture, playing (yours mirrored, as a mirror would). */
function Picture({ stream, mirrored }: { stream: MediaStream; mirrored: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    void v.play().catch(() => undefined);
  }, [stream]);
  return <video ref={video} className={cx(s.picture, mirrored && s.mirrored)} autoPlay playsInline muted />;
}

interface Drag {
  readonly key: TileKey;
  readonly x: number;
  readonly y: number;
}

const editable = (el: EventTarget | null): boolean => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/**
 * Every picture of a call in one place (BLG-1983): the cameras and the shared screen, side by side
 * or one big with the rest floating over it. Drag a floating one anywhere, pull its corner to
 * resize it; drag one onto another in the grid to swap them. Click any (your own too) to make it
 * big, double-click the big one for full screen; each picture has the same two as buttons. Full
 * screen keeps the call's buttons, with Exit Full Screen named, and the chat pops up on the right.
 * The pictures are the same elements wherever they go, so nothing blinks as they move.
 */
export function CallArea({ call, onBig }: { call: CallView; onBig: (cameras: string) => void }) {
  const engine = useCallEngine();
  const live = useCallLive();
  const arr = useArrangement(call.id);
  const spot = useCallPlace(call.conversation);
  const me = useApp((st) => st.network.self?.peerId ?? call.people.find((p) => p.me)?.peerId ?? '');
  const full = live.theater;
  const canvas = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [drag, setDrag] = useState<Drag | undefined>();
  const [resizing, setResizing] = useState(false);
  const [tool, setTool] = useState<StageTool>('look');

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- what's shown, and where

  const mine = call.people.find((p) => p.me);
  const myKey = camOf(mine?.peerId ?? me);
  const sharer = live.stage ? call.people.find((p) => p.peerId === live.stage?.by) : undefined;
  const everyone = [...call.people.filter((p) => !p.me), ...(mine ? [mine] : [])];
  // In full screen with no shared screen, people without a camera are there too, as their picture.
  const shown = everyone.filter((p) => live.cameras[p.peerId] || (full && !live.stage));
  const keys: TileKey[] = [...(live.stage ? (['screen'] as const) : []), ...shown.map((p) => camOf(p.peerId))];
  const main = mainOf(keys, arr.focus, myKey, full);
  const area = { ...size, ...(full ? { bottom: BAR_ROOM } : {}) };
  const placed = place(keys, main, arr, area);
  const order = inOrder(keys, arr.order);
  const screenBig = main === 'screen';

  // Asked for at the size they're shown.
  const big = [...placed]
    .filter(([k, r]) => r.w >= BIG_PX && k !== 'screen' && k !== myKey)
    .slice(0, MOST_BIG)
    .map(([k]) => peerOf(k))
    .join(',');
  useEffect(() => onBig(big), [big, onBig]);
  useEffect(() => () => onBig(''), [onBig]);

  // A change of places glides; resizing the window or the chat beside it doesn't lag behind.
  const sign = JSON.stringify([keys, main, arr.order, arr.spots, arr.facesHidden, full]);
  const glide = useRef({ sign, until: 0 });
  if (glide.current.sign !== sign) glide.current = { sign, until: performance.now() + GLIDE_MS };
  const gliding = !resizing && performance.now() < glide.current.until;
  const [, settle] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => settle((n) => n + 1), GLIDE_MS + 20);
    return () => clearTimeout(t);
  }, [sign]);

  const makeBig = (key: TileKey): void => arrange(call.id, { focus: key });
  const toGrid = (): void => arrange(call.id, { focus: null });
  const fullScreen = (key?: TileKey): void => {
    if (key) makeBig(key);
    void engine.setTheater(true);
  };

  // ---- dragging, resizing, arrow keys

  const grab = useRef<{ key: TileKey; px: number; py: number; from: Placed; moved: boolean } | undefined>(undefined);
  const onDown = (key: TileKey, from: Placed) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || from.role === 'main') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { key, px: e.clientX, py: e.clientY, from, moved: false };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = grab.current;
    if (!g) return;
    const dx = e.clientX - g.px;
    const dy = e.clientY - g.py;
    if (!g.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    g.moved = true;
    const at = { key: g.key, x: g.from.x + dx, y: g.from.y + dy };
    setDrag(at);
    if (g.from.role !== 'cell') return;
    const over = cellAt(placed, g.key, at.x + g.from.w / 2, at.y + g.from.h / 2);
    if (over) arrange(call.id, { order: swapped(order, g.key, over) });
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const g = grab.current;
    grab.current = undefined;
    setDrag(undefined);
    if (!g || e.type === 'pointercancel') return;
    if (!g.moved) return makeBig(g.key);
    if (g.from.role === 'float') arrange(call.id, { spots: { ...arr.spots, [g.key]: spotAt(area, g.from, g.from.x + e.clientX - g.px, g.from.y + e.clientY - g.py) } });
  };
  const pull = useRef<{ key: TileKey; px: number; from: Rect } | undefined>(undefined);
  const onPull = {
    down: (key: TileKey, from: Rect) => (e: ReactPointerEvent<HTMLSpanElement>) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      pull.current = { key, px: e.clientX, from };
      setResizing(true);
    },
    move: (e: ReactPointerEvent<HTMLSpanElement>): void => {
      const p = pull.current;
      if (!p) return;
      e.stopPropagation();
      arrange(call.id, { spots: { ...arr.spots, [p.key]: resizedSpot(area, p.from, p.from.w + e.clientX - p.px) } });
    },
    up: (e: ReactPointerEvent<HTMLSpanElement>): void => {
      if (!pull.current) return;
      e.stopPropagation();
      pull.current = undefined;
      setResizing(false);
    },
  };
  const onTileKey = (key: TileKey, at: Placed) => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      return at.role === 'main' ? fullScreen(key) : makeBig(key);
    }
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step || at.role === 'main') return;
    e.preventDefault();
    if (at.role === 'cell') {
      const next = order[order.indexOf(key) + (step[0]! + step[1]!)];
      if (next) arrange(call.id, { order: swapped(order, key, next) });
      return;
    }
    arrange(call.id, { spots: { ...arr.spots, [key]: spotAt(area, at, at.x + step[0]! * area.w * KEY_STEP, at.y + step[1]! * area.h * KEY_STEP) } });
  };

  // ---- the shared screen's tools

  const streamBy = live.stage?.by;
  useEffect(() => setTool('look'), [streamBy]);
  const onEscape = useCallback(() => {
    if (tool !== 'look') setTool('look');
    else if (engine.get().theater) void engine.setTheater(false);
  }, [tool, engine]);
  const hasStage = Boolean(live.stage);
  const over = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      // With a shared screen, Esc is the stage's first (a half-asked question).
      if (e.key === 'Escape') return hasStage ? undefined : onEscape();
      if (!screenBig || !over.current || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return;
      const next = toolForKey(e.key);
      if (next) setTool(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasStage, screenBig, onEscape]);
  // A browser leaves full screen on its own Esc, without a key press here.
  useEffect(() => {
    if (inApp()) return;
    const onChange = (): void => {
      if (!document.fullscreenElement && engine.get().theater) void engine.setTheater(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [engine]);

  // ---- full screen: the bar goes once you just look

  const [barAway, setBarAway] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onBar = useRef(false);
  const wake = useCallback((): void => {
    setBarAway(false);
    clearTimeout(idle.current);
    if (full) idle.current = setTimeout(() => !onBar.current && setBarAway(true), BAR_IDLE_MS);
  }, [full]);
  useEffect(() => {
    wake();
    return () => clearTimeout(idle.current);
  }, [wake]);

  // ---- words

  const others = call.people.filter((p) => !p.me);
  const names = others.length ? namesOf(others) : 'The others';
  const marking = useMarking(engine, me)
    .map((id) => call.people.find((p) => p.peerId === id))
    .filter((p): p is CallPersonView => Boolean(p));
  const coach = useCoach(sharer?.me ? 'share' : 'watch');
  const hint = tool === 'look' && marking.length ? `${namesOf(marking)} ${marking.length === 1 ? 'is' : 'are'} pointing` : toolWords(tool, Boolean(sharer?.me), names);
  const title = sharer ? (sharer.me ? (mine?.camera ? 'They see your screen and your camera' : 'They see your screen') : `${sharer.name}’s screen`) : spot;

  const more = useMemo<ActionItem[]>(() => {
    const moved = Object.keys(arr.spots).length > 0 || arr.order.length > 0;
    const floating = keys.length > 1 && Boolean(main);
    return [
      ...(sharer?.me ? [{ label: 'Share Something Else…', icon: 'screenShare' as const, onSelect: () => void engine.share() }] : []),
      ...(floating ? [{ label: 'Hide the Small Pictures', icon: 'eyeOff' as const, checked: arr.facesHidden, onSelect: () => arrange(call.id, { facesHidden: !arr.facesHidden }) }] : []),
      { label: 'Put the Pictures Back', icon: 'undo' as const, disabled: !moved, onSelect: () => arrange(call.id, { spots: {}, order: [] }) },
      ...(screenBig ? [{ label: 'Clear Everyone’s Drawings', icon: 'eraser' as const, onSelect: () => engine.stageSend({ k: 'clear', by: me }) }] : []),
      ...(screenBig ? [{ label: 'How Pointing Works', icon: 'pointer' as const, onSelect: coach.again }] : []),
      ...(sharer ? (sharer.me ? shareItems(live.mode, (m) => engine.setShareMode(m)) : wantItems(sharer.name, live.mode, live.want, (m) => engine.setWant(m))) : []),
    ];
  }, [arr, keys.length, main, sharer, screenBig, live.mode, live.want, engine, call.id, coach.again, me]);

  const tile = (key: TileKey) => {
    const at = placed.get(key);
    if (!at) return null;
    const person = key === 'screen' ? sharer : call.people.find((p) => p.peerId === peerOf(key));
    if (!person) return null;
    const stream = key === 'screen' ? undefined : live.cameras[person.peerId];
    const held = drag?.key === key;
    const label = key === 'screen' ? (person.me ? 'Your screen' : `${person.name}’s screen`) : person.me ? 'Your camera' : stream ? `${person.name}’s camera` : person.name;
    const isMain = at.role === 'main';
    const quiet = key === 'screen' && isMain;
    return (
      <div
        key={key}
        role={quiet ? undefined : 'group'}
        tabIndex={quiet ? -1 : 0}
        aria-label={quiet ? undefined : label}
        data-tile={key}
        data-role={at.role}
        className={cx(s.tile, s[at.role], held && s.held, key !== 'screen' && live.speaking.has(person.peerId) && !person.muted && s.speaking)}
        style={{ left: held ? drag.x : at.x, top: held ? drag.y : at.y, width: at.w, height: at.h }}
        onPointerDown={onDown(key, at)}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={isMain && key !== 'screen' && !full ? () => fullScreen() : undefined}
        onKeyDown={onTileKey(key, at)}
      >
        {key === 'screen' ? <Stage call={call} tool={tool} active={isMain} onEscape={onEscape} /> : stream ? <Picture stream={stream} mirrored={Boolean(person.me)} /> : <span className={s.noCamera}><Avatar name={person.name} id={person.peerId} size={Math.round(Math.min(96, at.h * 0.5))} /></span>}
        {quiet ? null : (
          <>
            <span className={s.name}>
              {person.muted && key !== 'screen' ? <Icon name="micOff" size={10} /> : key === 'screen' ? <Icon name="screenShare" size={10} /> : null}
              {key === 'screen' ? label : person.me ? 'You' : person.name}
            </span>
            <span className={s.tileButtons} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              {isMain ? (
                keys.length > 1 ? (
                  <TileButton label="Show Everyone Side by Side" icon="grid" onClick={toGrid} />
                ) : null
              ) : (
                <TileButton label="Make This Big" icon="expand" onClick={() => makeBig(key)} />
              )}
              {full ? null : <TileButton label="Full Screen" icon="fullScreen" onClick={() => fullScreen(key)} />}
            </span>
            {at.role === 'float' ? <span className={s.corner} aria-hidden="true" onPointerDown={onPull.down(key, at)} onPointerMove={onPull.move} onPointerUp={onPull.up} onPointerCancel={onPull.up} /> : null}
          </>
        )}
      </div>
    );
  };

  // The same order on the page whatever the arrangement: moving never makes a picture again.
  const coaching = screenBig && coach.open && Boolean(sharer) && others.length > 0;
  return (
    <section
      className={cx(s.area, full && s.full, full && barAway && s.idle)}
      aria-label="Call pictures"
      onPointerMove={wake}
      onPointerEnter={() => (over.current = true)}
      onPointerLeave={() => (over.current = false)}
    >
      <div ref={canvas} className={cx(s.canvas, gliding && s.gliding)}>
        {[...keys].sort().map(tile)}
        {full && !others.length ? <p className={s.waiting}>Waiting for them to pick up</p> : null}
        {coaching && sharer ? (
          <StageCoach
            kind={sharer.me ? 'share' : 'watch'}
            by={sharer.me ? (others[0]?.peerId ?? me) : me}
            name={sharer.me ? (others[0]?.name ?? '') : 'You'}
            sharer={sharer.name}
            others={names}
            onPoint={() => {
              setTool('point');
              coach.close();
            }}
            onClose={coach.close}
          />
        ) : null}
      </div>
      {full || live.stage ? (
        <div
          className={cx(s.bar, full && barAway && s.barAway)}
          role="toolbar"
          aria-label={full ? 'The call' : 'The shared screen'}
          onPointerEnter={() => (onBar.current = true)}
          onPointerLeave={() => {
            onBar.current = false;
            wake();
          }}
        >
          {full ? (
            <>
              <Clock since={call.startedAt} />
              <CallControls call={call} />
            </>
          ) : (
            <span className={s.what}>
              <strong>{title}</strong>
              <span aria-live="polite">{screenBig ? hint : 'Click the small screen to make it big again'}</span>
            </span>
          )}
          {screenBig ? <StageTools tool={tool} pick={setTool} /> : null}
          <span className={s.view}>
            {keys.length > 1 ? (
              <IconButton icon={main ? 'grid' : 'focus'} label={main ? 'Show Everyone Side by Side' : 'Make One Big'} onClick={() => (main ? toGrid() : makeBig(live.stage ? 'screen' : order[0]!))} />
            ) : null}
            {full ? null : (
              <>
                <IconButton icon="chat" label={arr.chatHidden ? 'Show the Chat' : 'Hide the Chat'} active={!arr.chatHidden} onClick={() => arrange(call.id, { chatHidden: !arr.chatHidden })} />
                <IconButton icon="fullScreen" label="Full Screen" onClick={() => fullScreen()} />
              </>
            )}
            <ActionsDropdown items={more}>
              <IconButton icon="more" label="More" />
            </ActionsDropdown>
          </span>
          {full ? (
            <Tip label="Back to Beluga" keys="esc" side="top">
              <button type="button" className={s.exit} onClick={() => void engine.setTheater(false)}>
                <Icon name="collapse" size={14} />
                Exit Full Screen
              </button>
            </Tip>
          ) : null}
        </div>
      ) : null}
      {full && screenBig && (tool !== 'look' || marking.length) && !barAway ? <p className={s.fullHint}>{hint}</p> : null}
      <div className={s.rail}>
        {live.stage ? <AskCard call={call} /> : null}
        {/* The chat is out of sight: what the others write pops up here instead. */}
        {full || (arr.chatHidden && live.stage) ? <CallChatPops conversation={call.conversation} place={spot} dark={full} /> : null}
      </div>
    </section>
  );
}

function TileButton({ label, icon, onClick }: { label: string; icon: 'grid' | 'expand' | 'fullScreen'; onClick: () => void }) {
  return (
    <Tip label={label}>
      <button type="button" className={s.tileButton} aria-label={label} onClick={onClick}>
        <Icon name={icon} size={13} />
      </button>
    </Tip>
  );
}

function Clock({ since }: { since: number }) {
  return <span className={s.clock}>{callLength(useSecond() - since)}</span>;
}

/** Watching: how the screen comes to you (BLG-743), as the sharer sends it or your own choice. */
function wantItems(name: string, mode: ShareMode, want: ShareMode | undefined, set: (m: ShareMode | undefined) => void): ActionItem[] {
  return [
    { label: `As ${name} Sends It`, separate: true, hint: mode === 'sharp' ? 'Sharp now' : 'Smooth now', checked: want === undefined, onSelect: () => set(undefined) },
    { label: 'Sharp', hint: 'Text stays crisp: full resolution, fewer frames', checked: want === 'sharp', onSelect: () => set('sharp') },
    { label: 'Smooth', hint: 'Motion stays fluid: every frame, softer when the network is tight', checked: want === 'smooth', onSelect: () => set('smooth') },
  ];
}

/** Sharing: every pixel of text, or every frame of motion, for everyone who didn't pick their own. */
function shareItems(mode: ShareMode, set: (m: ShareMode) => void): ActionItem[] {
  return [
    { label: 'Sharp', separate: true, hint: 'Text stays crisp: full resolution, fewer frames', checked: mode === 'sharp', onSelect: () => set('sharp') },
    { label: 'Smooth', hint: 'Motion stays fluid: every frame, softer when the network is tight', checked: mode === 'smooth', onSelect: () => set('smooth') },
  ];
}
