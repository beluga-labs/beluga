import { type CSSProperties, useEffect, useState } from 'react';
import { Icon } from '../components/Icon.js';
import type { IconName } from '../components/Icon.js';
import { Tip, cx } from '../components/ui.js';
import type { CallEngine } from './engine.js';
import { PointerMark } from './PointerMark.js';
import s from './callarea.module.css';

/** What your mouse does on a shared screen. `look`: nothing, and nobody sees it. */
export type StageTool = 'look' | 'point' | 'draw' | 'box';

const TOOLS: ReadonlyArray<{ readonly id: StageTool; readonly label: string; readonly icon: IconName; readonly key: string; readonly tip: string }> = [
  { id: 'look', label: 'Look', icon: 'eye', key: 'V', tip: 'Just look: nobody sees your mouse' },
  { id: 'point', label: 'Point', icon: 'pointer', key: 'P', tip: 'Show everyone your pointer' },
  { id: 'draw', label: 'Draw', icon: 'pencil', key: 'D', tip: 'Draw on the screen for everyone' },
  { id: 'box', label: 'Box', icon: 'square', key: 'B', tip: 'Put a box around something for everyone' },
];

/** The tool a key picks, if any. */
export const toolForKey = (key: string): StageTool | undefined => TOOLS.find((t) => t.key.toLowerCase() === key.toLowerCase())?.id;

/** What the tool in your hand does, and who sees it. */
export function toolWords(tool: StageTool, mine: boolean, others: string): string {
  if (tool === 'point') return 'Everyone sees your pointer. Click to make a ripple';
  if (tool === 'draw') return 'Drag to draw. Everyone sees it, then it fades';
  if (tool === 'box') return 'Drag a box around something. Everyone sees it, then it fades';
  return mine ? `${others} can point and draw here. It shows on your real screen too` : 'Only you see your mouse. Pick Point to show it to everyone';
}

/** The tools, by name: one is always picked, so it's plain what your mouse does. */
export function StageTools({ tool, pick }: { tool: StageTool; pick: (t: StageTool) => void }) {
  return (
    <span className={s.tools} role="radiogroup" aria-label="Your mouse on the shared screen">
      {TOOLS.map((t) => (
        <Tip key={t.id} label={t.tip} keys={t.key} side="top">
          <button type="button" role="radio" aria-checked={tool === t.id} aria-label={t.label} className={cx(s.tool, tool === t.id && s.toolOn, tool === t.id && t.id !== 'look' && s.toolLive)} onClick={() => pick(t.id)}>
            <Icon name={t.icon} size={14} />
            <span className={s.toolLabel}>{t.label}</span>
          </button>
        </Tip>
      ))}
    </span>
  );
}

/** Someone counts as pointing this long after their last move, mark or click. */
const MARKING_MS = 2_500;

/** Who else points or draws on the shared screen now (peer ids). */
export function useMarking(engine: CallEngine, me: string): readonly string[] {
  const [who, setWho] = useState<readonly string[]>([]);
  useEffect(() => {
    const last = new Map<string, number>();
    const say = (): void => {
      const now = performance.now();
      for (const [by, at] of last) if (now - at > MARKING_MS) last.delete(by);
      setWho((w) => (w.length === last.size && w.every((x) => last.has(x)) ? w : [...last.keys()]));
    };
    const off = engine.onStage((m) => {
      if (m.by === me || (m.k !== 'laser' && m.k !== 'ink' && m.k !== 'ping')) return;
      if (m.k === 'laser' && m.x < 0) last.delete(m.by);
      else last.set(m.by, performance.now());
      say();
    });
    const t = setInterval(say, 1_000);
    return () => {
      off();
      clearInterval(t);
    };
  }, [engine, me]);
  return who;
}

const COACH = { watch: 'beluga.call.coach.watch.v1', share: 'beluga.call.coach.share.v1' } as const;
type CoachKind = keyof typeof COACH;
const seen = (kind: CoachKind): boolean => {
  try {
    return localStorage.getItem(COACH[kind]) !== null;
  } catch {
    return true;
  }
};

/** Whether to explain the tools now: once on this computer for watching and once for sharing, or when you ask (`again`). */
export function useCoach(kind: CoachKind): { readonly open: boolean; readonly again: () => void; readonly close: () => void } {
  const [done, setDone] = useState<Readonly<Record<CoachKind, boolean>>>(() => ({ watch: seen('watch'), share: seen('share') }));
  return {
    open: !done[kind],
    again: () => setDone((d) => ({ ...d, [kind]: false })),
    close: () => {
      setDone((d) => ({ ...d, [kind]: true }));
      try {
        localStorage.setItem(COACH[kind], '1');
      } catch {
        // No storage: it shows again next time.
      }
    },
  };
}

/** The tools explained by showing one: a pointer with a face that glides over a small screen, and who sees it. */
export function StageCoach({ kind, by, name, sharer, others, onPoint, onClose }: { kind: CoachKind; by: string; name: string; sharer: string; others: string; onPoint: () => void; onClose: () => void }) {
  const still: CSSProperties = { left: 0, top: 0 };
  return (
    <aside className={s.coach} aria-label="How pointing works" onPointerDown={(e) => e.stopPropagation()}>
      <div className={s.coachScreen} aria-hidden="true">
        <span />
        <span />
        <span />
        <div className={s.coachPointer}>
          <PointerMark by={by} name={name} style={still} />
        </div>
      </div>
      <div className={s.coachText}>
        <strong>{kind === 'watch' ? `Show what you mean on ${sharer}’s screen` : `${others} can point at your screen`}</strong>
        <p>
          {kind === 'watch'
            ? 'With Point, everyone sees your mouse with your name. Draw and Box leave a mark that fades by itself. You can’t click or type on their computer.'
            : 'You see their pointers and drawings on your real screen, each with a name, in any app. They can’t click or type on your computer.'}
        </p>
        <div className={s.coachActions}>
          {kind === 'watch' ? (
            <>
              <button type="button" className={s.coachGo} onClick={onPoint}>
                Try Pointing
              </button>
              <button type="button" className={s.coachLater} onClick={onClose}>
                Not Now
              </button>
            </>
          ) : (
            <button type="button" className={s.coachGo} onClick={onClose}>
              Got It
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
