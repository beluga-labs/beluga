import { type ComponentType, Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { View } from '@beluga/core/store.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../../components/Icon.js';
import { IconButton, cx } from '../../components/ui.js';
import { SplitPaneProvider, UiStore, useApp, useBeluga } from '../../lib/beluga.js';
import { computerWord } from '../../lib/os-words.js';
import { shortcutKeys } from '../../lib/shortcuts.js';
import { MenuSheet } from '../../dialogs/MenuSheet.js';
import { ResizeHandle } from '../panel/ResizeHandle.js';
import { SignalMark } from '../signal-marks.js';
import { workspaceSignal } from '../attention-model.js';
import { type Pane, moveDivider, normalSizes } from './split-model.js';
import { closePaneById, evenPanes, focusPane, toggleFull } from './split-actions.js';
import { getSplit, setSplit, useSplit } from './split-store.js';
import { type PaneClient, paneClient } from './pane-client.js';
import { PaneContext } from './pane-context.js';
import s from './split.module.css';

/** A divider moved by the keyboard: this much of the width a step. */
const KEY_STEP = 0.03;

/**
 * Chats side by side (BLG-1498), in the center under the toolbar: each pane its chat, live, with
 * its own message box. The focused pane is the window's page (the toolbar, the panel and the
 * sidebar's highlight follow it); a click anywhere in another pane gives it the focus.
 * `body`: what a pane draws for its chat (the center's own route, seen through the pane).
 */
export function SplitView({ body }: { body: ComponentType }) {
  const panes = useSplit((st) => st.panes);
  const focus = useSplit((st) => st.focus);
  const sizes = useSplit((st) => st.sizes);
  const full = useSplit((st) => st.full);
  const row = useRef<HTMLDivElement>(null);
  const shares = normalSizes(sizes, panes.length);

  /** The divider right of pane `at` follows the pointer. */
  const drag = (at: number, x: number): void => {
    const box = row.current?.getBoundingClientRect();
    if (!box?.width) return;
    const before = shares.slice(0, at).reduce((a, b) => a + b, 0);
    setSplit(moveDivider(getSplit(), at, (x - box.left) / box.width - before));
  };

  return (
    <div ref={row} className={s.split} data-split={panes.length} data-split-full={full ? '' : undefined} role="group" aria-label="Chats side by side">
      {panes.map((pane, i) => (
        <Fragment key={pane.id}>
          {i > 0 ? (
            <ResizeHandle
              axis="x"
              label="Resize the chats beside it"
              className={s.divider}
              onMove={(x) => drag(i - 1, x)}
              onReset={evenPanes}
              onStep={(dir) => {
                const now = getSplit();
                const sh = normalSizes(now.sizes, now.panes.length);
                // → widens the pane on the left.
                setSplit(moveDivider(now, i - 1, sh[i - 1]! - dir * KEY_STEP));
              }}
            />
          ) : null}
          <SplitPane pane={pane} focused={i === focus} share={shares[i] ?? 1 / panes.length} first={i === 0} last={i === panes.length - 1} full={full} body={body} />
        </Fragment>
      ))}
    </div>
  );
}

interface PaneProps {
  readonly pane: Pane;
  readonly focused: boolean;
  readonly share: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly full: boolean;
  readonly body: ComponentType;
}

function SplitPane({ pane, focused, share, first, last, full, body: Body }: PaneProps) {
  const { client: home, ui: windowUi } = useBeluga();
  const lens = useRef<PaneClient | undefined>(undefined);
  // Going somewhere from inside the pane (a link, a chat sent from a new one) is the window's, from this pane.
  lens.current ??= paneClient(home, pane.view, (view) => goFrom(home, pane.id, view));
  // The pane's own box, menus and the like; the palette, Settings and the bell stay the window's.
  const ui = useMemo(() => new UiStore(windowUi), [windowUi]);
  useLayoutEffect(() => lens.current!.setView(pane.view), [pane.view]);
  useEffect(() => {
    const it = lens.current!;
    it.revive();
    return () => it.dispose();
  }, []);
  // Its whole conversation, as opening it does (a pane kept from last time was never opened).
  const wsId = pane.view.kind === 'workspace' ? pane.view.id : undefined;
  useEffect(() => {
    if (wsId) void home.api.workspaces.load(wsId).catch(() => undefined);
  }, [home, wsId]);
  const context = useMemo(() => ({ id: pane.id, focused }), [pane.id, focused]);
  const take = (): void => {
    if (!focused) focusPane(home, pane.id);
  };
  return (
    <section
      className={cx(s.pane, focused && s.focused)}
      style={{ flexGrow: share }}
      data-chat-pane={pane.id}
      data-pane-focus={focused ? 'true' : 'false'}
      aria-label={focused ? 'Focused chat' : 'Chat'}
      onPointerDownCapture={take}
      // Typing in it, or tabbing into it, takes it too.
      onKeyDownCapture={take}
      onKeyUpCapture={(e) => (e.key === 'Tab' ? take() : undefined)}
    >
      <PaneHeader pane={pane} focused={focused} first={first} last={last} full={full} />
      <PaneContext.Provider value={context}>
        <SplitPaneProvider client={lens.current.client} ui={ui}>
          <div className={s.body}>
            <Body />
          </div>
          {/* Its menus act on its chat: drawn here, with its state (the window's sheets stay the window's). */}
          <MenuSheet />
        </SplitPaneProvider>
      </PaneContext.Provider>
    </section>
  );
}

/** From inside pane `id`: that pane takes the focus, and the window goes to `view` (it shows there). */
function goFrom(home: ReturnType<typeof useBeluga>['client'], id: string, view: View): void {
  const split = getSplit();
  const at = split.panes.findIndex((p) => p.id === id);
  if (at >= 0 && at !== split.focus) setSplit({ ...split, focus: at });
  home.store.dispatch({ type: 'view', view });
}

/** A pane's name, and how its chat is doing: the window's state (the pane's own is the same, but for its page). */
function PaneHeader({ pane, focused, first, last, full }: { pane: Pane; focused: boolean; first: boolean; last: boolean; full: boolean }) {
  const { client: home } = useBeluga();
  const title = usePaneTitle(pane.view);
  const close = (e: MouseEvent): void => {
    e.stopPropagation();
    closePaneById(home, pane.id);
  };
  return (
    <header
      className={cx(s.head, first && s.headFirst)}
      // A middle click closes it, as a browser's tab.
      onAuxClick={(e) => (e.button === 1 ? close(e) : undefined)}
      data-tauri-drag-region
    >
      <span className={s.mark} aria-hidden>
        {title.mark}
      </span>
      <span className={s.name} data-tauri-drag-region>
        {title.name}
      </span>
      {title.where ? (
        <span className={s.where} data-tauri-drag-region>
          {title.where}
        </span>
      ) : null}
      <span className={cx(s.tools, (full && last) || focused ? s.toolsShown : undefined)}>
        {full && last ? <IconButton icon="collapse" label="Exit Full Screen" keys={shortcutKeys('split-full')} onClick={() => toggleFull(home)} /> : null}
        <IconButton icon="x" label={`Close ${title.name} here`} keys={focused ? shortcutKeys('split-close') : undefined} onClick={close} className={s.close} />
      </span>
    </header>
  );
}

interface PaneTitle {
  readonly name: string;
  readonly where?: string;
  readonly mark: ReactNode;
}

function usePaneTitle(view: View): PaneTitle {
  const ws = useApp((st) => (view.kind === 'workspace' ? findWorkspace(st.projects, view.id) : undefined));
  const project = useApp((st) => (ws ? st.projects.find((p) => p.root && p.workspaces.some((w) => w.id === ws.id))?.name : view.kind === 'draft' || view.kind === 'draft_worktree' ? st.projects.find((p) => p.id === view.projectId)?.name : undefined));
  const signal = useApp((st) => (ws ? workspaceSignal(st, ws) : undefined), (a, b) => a?.level === b?.level && a?.unread === b?.unread && a?.working === b?.working);
  const icon = ws?.kind === 'worktree' ? 'branch' : view.kind === 'assistant' ? 'laptop' : view.kind === 'draft_worktree' ? 'branch' : 'chat';
  const plain = <Icon name={icon} size={13} />;
  const mark = signal ? <SignalMark signal={signal} fallback={plain} working={ws?.kind === 'worktree' ? 'worktree' : 'claude'} /> : plain;
  if (view.kind === 'assistant') return { name: `Your ${computerWord()}`, mark };
  if (view.kind === 'draft') return { name: 'New Chat', ...(project ? { where: project } : {}), mark };
  if (view.kind === 'draft_worktree') return { name: 'New Worktree', ...(project ? { where: project } : {}), mark };
  return { name: ws?.name ?? 'Chat', ...(project ? { where: project } : {}), mark };
}
