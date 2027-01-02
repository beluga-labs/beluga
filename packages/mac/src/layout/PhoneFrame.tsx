import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconButton, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { phoneEntryPrefs, phoneExitPrefs } from '../lib/phone-layout.js';
import { usePhoneBack } from '../lib/phone-back.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { CenterPane, PanelPane } from '../machines/MachinePane.js';
import { FrameContext } from './frame.js';
import { DOCK_THEME } from './RightPanel.js';
import { Sidebar } from './Sidebar.js';
import { useDrawerSwipe } from './use-drawer-swipe.js';
import { useWindowWidth } from './panel/ResizeHandle.js';
import s from './Shell.module.css';

const noop = (): void => undefined;

/**
 * The on-screen keyboard (docs/web.md, "On a phone"): the frame is as tall as what it leaves. Android's Chrome makes
 * the page itself shorter (the viewport's interactive-widget). iOS Safari lays the keyboard over the page and may push
 * the page up under the toolbar, so there the frame takes the visual viewport's height and place, and the page goes
 * back to its top. Where the page itself got shorter, CSS has its height (100dvh) in the same frame: nothing is set, so
 * nothing is drawn twice. A page you pinched bigger is left alone: that's no keyboard.
 */
function useKeyboardRoom(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let height = -1;
    let top = -1;
    const fit = (): void => {
      if (vv.scale > 1.01) return;
      if (window.scrollY) window.scrollTo(0, 0);
      // 0: nothing lies over the page.
      const nextHeight = vv.height >= root.clientHeight - 1 ? 0 : Math.round(vv.height);
      const nextTop = Math.round(vv.offsetTop);
      if (nextHeight !== height) {
        height = nextHeight;
        if (height) root.style.setProperty('--phone-vh', `${height}px`);
        else root.style.removeProperty('--phone-vh');
      }
      if (nextTop !== top) root.style.setProperty('--phone-top', `${(top = nextTop)}px`);
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
      root.style.removeProperty('--phone-vh');
      root.style.removeProperty('--phone-top');
    };
  }, []);
}

const FIELD = 'textarea, input, [contenteditable="true"]';

/** Something has the screen's attention (the drawer, the panel, a field you write in): what comes by itself waits (visitor.module.css). On the root, so no style rule has to look for it. */
function usePhoneBusy(covered: boolean): void {
  useEffect(() => {
    const root = document.documentElement;
    const say = (): void => void root.toggleAttribute('data-phone-busy', covered || Boolean(document.activeElement?.matches(FIELD)));
    say();
    document.addEventListener('focusin', say);
    // After the focus has gone where it goes: a move from one field to the next isn't a pause.
    const left = (): void => void setTimeout(say);
    document.addEventListener('focusout', left);
    return () => {
      document.removeEventListener('focusin', say);
      document.removeEventListener('focusout', left);
      root.removeAttribute('data-phone-busy');
    };
  }, [covered]);
}

/** Patch the preferences only when the patch changes something. */
const patch = (next: Partial<ReturnType<typeof getPrefs>>): void => {
  if (Object.keys(next).length) setPrefs(next);
};

/** Which page is open, as a key: a new page (not a redraw of this one) closes the drawer and the sheet. */
const pageKey = (view: { kind: string; id?: unknown }): string => (view.kind === 'plugin' ? JSON.stringify(view) : `${view.kind}:${String(view.id ?? '')}`);

/**
 * The window on a phone (BLG-6; lib/phone-layout.ts): one column. The page fills the screen; the
 * sidebar is a drawer over it (the toolbar's sidebar button opens it, the scrim or a picked row
 * or a swipe closes it, a swipe brings it in) and the panel (changes, files, info) a sheet over it with its own Close. Same
 * regions as the desktop frame (Workbench.tsx), so every page and tab is the one you know.
 */
export function PhoneFrame() {
  const prefs = usePrefs();
  const [panelOpen, setPanelOpen] = useState(false);
  const width = useWindowWidth();
  const page = useApp((st) => pageKey(st.view as { kind: string; id?: unknown }));

  // In: the page first. Out (a wider window): the sidebar is back where it was.
  useLayoutEffect(() => {
    patch(phoneEntryPrefs(getPrefs()));
    return () => patch(phoneExitPrefs(getPrefs()));
  }, []);

  // A row picked in the drawer (or a link anywhere) opens its page: the drawer and the sheet get out of the way.
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    patch({ ...(getPrefs().sidebar ? { sidebar: false } : {}), ...(getPrefs().inspector ? { inspector: false } : {}) });
  }, [page]);

  const drawer = prefs.sidebar;
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPrefs({ sidebar: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer]);

  useKeyboardRoom();
  usePhoneBusy(drawer || panelOpen);

  const frame = useRef<HTMLDivElement>(null);
  const drawerEl = useRef<HTMLDivElement>(null);
  const scrimEl = useRef<HTMLDivElement>(null);
  const setDrawer = useCallback((open: boolean): void => patch(open === getPrefs().sidebar ? {} : { sidebar: open }), []);
  useDrawerSwipe(frame, drawerEl, scrimEl, drawer, !panelOpen, setDrawer);
  usePhoneBack(() => {
    const open = getPrefs();
    if (!open.sidebar && !open.inspector) return false;
    setPrefs(open.sidebar ? { sidebar: false } : { inspector: false });
    return true;
  });

  const shared = useMemo(() => ({ onPanelMin: noop, onCenterMin: noop, onPanelOpen: setPanelOpen, panelOpen, onPlanShowing: noop, planShowing: false, centerRoom: width }), [panelOpen, width]);

  return (
    <FrameContext.Provider value={shared}>
      <div ref={frame} className={cx(s.frame, s.phoneFrame, DOCK_THEME.className)} data-layout="phone" data-covered={drawer || panelOpen}>
        <div className={s.phoneCenter} data-region="center" inert={drawer || panelOpen}>
          <CenterPane />
        </div>
        <div className={cx(s.phoneSheet, panelOpen && s.phoneOpen)} role="dialog" aria-label="Changes, files and info" aria-modal={panelOpen} aria-hidden={!panelOpen} inert={!panelOpen}>
          <div className={s.phoneSheetBar}>
            <IconButton size="large" icon="x" label="Close the panel" onClick={() => setPrefs({ inspector: false })} />
          </div>
          <div className={s.phoneSheetBody}>
            <PanelPane onMinWidth={noop} />
          </div>
        </div>
        <div ref={scrimEl} className={cx(s.phoneScrim, drawer && s.phoneOpen)} aria-hidden onClick={() => setPrefs({ sidebar: false })} />
        <div ref={drawerEl} className={cx(s.phoneDrawer, drawer && s.phoneOpen)} aria-hidden={!drawer} inert={!drawer}>
          <Sidebar />
        </div>
      </div>
    </FrameContext.Provider>
  );
}
