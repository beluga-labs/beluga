import { usePhoneLayout } from '../lib/phone-layout.js';
import { RemoteList } from '../machines/RemoteList.js';
import { remoteDashboards, remoteSentinels } from '../machines/remote-work.js';
import { useComputerSources } from '../factory/sidebar/use-sidebar-work.js';
import { SharedByTeam } from './place.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FIRST_SENTINEL_CHAT, MAX_RUN_AT_ONCE, type Sentinel, type SentinelState, sentinelChatChannel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { HereMark } from '../machines/HereMark.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Empty, IconButton, Tip } from '../components/ui.js';
import { projectsOf } from './step-parts.js';
import { useActions } from '../lib/actions.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { settleInto } from '../lib/nav.js';
import type { View } from '@beluga/core/store.js';
import { isShortcut, shortcutKeys } from '../lib/shortcuts.js';
import { currentSheet, openSheet } from '../lib/sheets.js';
import { useClock } from '../lib/window-active.js';
import { PickMenu } from '../tasks/PickMenu.js';
import { closeGallery, openGallery, useGallery } from './board/gallery.js';
import { WidgetGallery } from './board/WidgetGallery.js';
import { Board } from './DashboardPage.js';
import { HomeHead, type HomeTab } from './HomeHead.js';
import { NeedsYou } from './NeedsYou.js';
import { RunStrip } from './RunStrip.js';
import { Pod } from './bot/Pod.js';
import { TellNew } from './bot/TellNew.js';
import { CoverSetting } from './CoverSetting.js';
import { FirstMeeting } from './bot/FirstMeeting.js';
import { NewOne } from './bot/NewOne.js';
import { AskPanel, SentinelChat } from './SentinelChat.js';
import { MAC_SCOPE, ON_FACTORY, filterSentinels, inScope, needsOf, scopesOf } from './sentinel-model.js';
import { lastDashboard, showDashboard, useRunsFolder, useSentinelActions, useSentinelState, useShownDashboard } from './use-sentinel.js';
import s from './home.module.css';
import { thisComputer } from '../lib/os-words.js';
import { useOpenFolderLabel } from '../lib/remote-open.js';

/**
 * Sentinel (docs/sentinel-bots.md): two halves, each a tab. Sentinels: every one you have as itself
 * (bot/Pod.tsx), who waits for you first, with a box to say what a new one should do, and the day's
 * runs on a strip. Dashboards: what they bring back, under what needs you. Asking your agent about
 * all of it opens the Sentinel chat as a panel beside the page, where its approvals show too. With
 * none yet, the page is the first meeting: say what you want, and the first one takes it.
 *
 * The views `sentinel`, `dashboard` and `sentinel_chat` all land here (old links, ⌘K and Back keep
 * working): `dashboard` picks the board, `sentinel_chat` opens the panel on that chat. The page
 * stays mounted between them, so the project, the board and the find field stay as you left them.
 */

const ALL = 'all';
/** On the dashboards, what needs you takes this many lines at most. */
const NEEDS_FIRST = 2;

export function SentinelHome() {
  const state = useSentinelState();
  const view = useApp((st) => st.view);
  const actions = useActions();
  const [scope, setScope] = useState<string | undefined>(view.kind === 'sentinel' ? view.projectId : undefined);
  const asking = view.kind === 'sentinel_chat';
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  // Sentinels do, dashboards show: one at a time, as the view says (the chat beside it keeps the one you were on).
  const board = view.kind === 'dashboard' ? (view.id ?? '') : asking ? view.board : undefined;
  const tab: HomeTab = board === undefined ? 'sentinels' : 'dashboards';
  useEffect(() => {
    if (view.kind === 'sentinel' && view.projectId !== undefined) setScope(view.projectId);
  }, [view]);
  /** One of the two, as a view: the page alone, or with the chat beside it. */
  const viewOf = (next: HomeTab, id: string | undefined, chat: string | undefined): View => {
    if (chat !== undefined) return { kind: 'sentinel_chat', chat, ...(next === 'dashboards' ? { board: id ?? '' } : {}) };
    return next === 'dashboards' ? { kind: 'dashboard', ...(id ? { id } : {}) } : { kind: 'sentinel', ...(scope ? { projectId: scope } : {}) };
  };
  const go = (next: HomeTab, id?: string): void => actions.run({ type: 'view', view: viewOf(next, id, asking ? (view.chat ?? active) : undefined) });
  // Once you ask, Ask Sentinel stays docked on the right until you close it.
  const docked = useAskDocked();
  const phone = usePhoneLayout();
  const any = state.items.length > 0;
  const making = any && view.kind === 'sentinel' && Boolean(view.making);
  // The last sentinel just went (deleted, with the chat docked beside the list): back to the first
  // visit, not into a conversation that was only open beside the page.
  const hadAny = useRef(any);
  useLayoutEffect(() => {
    const emptied = hadAny.current && !any;
    hadAny.current = any;
    if (emptied && asking) return void actions.run({ type: 'view', view: { kind: 'sentinel' } });
    if (asking) setAskDocked(true);
    // Not on a phone (BLG-8): there it would cover the page you came to see; it opens when you ask.
    else if (docked && !phone && any && (view.kind === 'sentinel' || view.kind === 'dashboard')) settleInto(() => actions.run({ type: 'view', view: viewOf(tab, board, active) }));
  }, [view, docked, any, phone]);
  // The widgets, beside the board they are for; they go when you leave it.
  const galleryFor = useGallery();
  const shownBoard = useShownDashboard();
  const gallery = tab === 'dashboards' ? state.dashboards?.find((x) => x.id === galleryFor && x.id === shownBoard) : undefined;
  useEffect(() => {
    if (galleryFor && (tab !== 'dashboards' || (shownBoard && shownBoard !== galleryFor))) closeGallery();
  }, [galleryFor, tab, shownBoard]);
  const close = (): void => {
    setAskDocked(false);
    settleInto(() => actions.run({ type: 'view', view: viewOf(tab, board, undefined) }));
  };

  if (!state.enabled) return <Empty icon="sentinel" title="Sentinel needs the Beluga app" detail={`Sentinels run on ${thisComputer()}, as you: open the Beluga app to make one.`} />;
  // Nothing set up yet: the conversation is the page (BLG-590). Once your agent makes the first
  // sentinel, the page shows it and the chat moves aside, docked on the right.
  if (!any && asking) {
    return (
      <div className={s.home} data-asking>
        <div className={s.middle} data-testid="sentinel-first-chat">
          <SentinelChat key={view.chat ?? 'main'} onClose={() => actions.run({ type: 'view', view: { kind: 'sentinel' } })} />
        </div>
      </div>
    );
  }
  return (
    <div className={s.home} data-asking={asking || undefined}>
      <div className={s.main}>
        {any ? (
          <HomeHead tab={tab} onTab={go}>
            <HeadActions tab={tab} scope={scope} />
          </HomeHead>
        ) : null}
        {/* Each half starts at its top. */}
        <div key={making ? 'making' : tab} className={s.page}>
          {!any ? <FirstMeeting /> : making ? <NewOne projectId={scope} onClose={() => go('sentinels')} /> : tab === 'dashboards' ? <Dashboards state={state} board={board || undefined} go={go} /> : <Lived state={state} scope={scope} setScope={setScope} />}
        </div>
      </div>
      {gallery ? (
        <AskPanel key="widgets" label="Widgets" keep="sentinel.widgets.width" wide={404}>
          <WidgetGallery d={gallery} />
        </AskPanel>
      ) : asking ? (
        <AskPanel key="chat">
          <SentinelChat key={view.chat ?? 'main'} onClose={close} />
        </AskPanel>
      ) : null}
    </div>
  );
}

/** Whether Ask Sentinel is docked beside the page: once you ask, until you close it (kept on this Mac). The dashboards have the whole width before that. */
const DOCKED = 'sentinel.ask.docked';
const dockListeners = new Set<() => void>();
const readDocked = (): boolean => {
  try {
    return localStorage.getItem(DOCKED) === '1';
  } catch {
    return false;
  }
};
function setAskDocked(on: boolean): void {
  if (readDocked() === on) return;
  try {
    localStorage.setItem(DOCKED, on ? '1' : '0');
  } catch {
    // Not kept: it still follows now.
  }
  for (const l of [...dockListeners]) l();
}
const useAskDocked = (): boolean =>
  useSyncExternalStore((l) => {
    dockListeners.add(l);
    return () => void dockListeners.delete(l);
  }, readDocked);

/** Open the Sentinel chat beside the page, and send it this (when there's something to send). */
function useAsk(): (text?: string) => void {
  const api = useApi();
  const { client } = useBeluga();
  const actions = useActions();
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  return (text) => {
    const said = text?.trim();
    if (said) void api.session.submit(said, { channel: sentinelChatChannel(active) });
    const now = client.store.getState().view;
    actions.run({ type: 'view', view: { kind: 'sentinel_chat', chat: active, ...(now.kind === 'dashboard' ? { board: now.id ?? '' } : {}) } });
  };
}

// ---------------------------------------------------------------- lived in

type Go = (tab: HomeTab, board?: string) => void;

/** What you can do on this half: ask your agent (while its chat is closed), and the one main action. */
function HeadActions({ tab, scope }: { tab: HomeTab; scope: string | undefined }) {
  const ask = useAsk();
  const a = useSentinelActions();
  const making = useApp((st) => st.view.kind === 'sentinel' && Boolean(st.view.making));
  const asking = useApp((st) => st.view.kind === 'sentinel_chat');
  const dashboard = useShownDashboard();
  const adding = useGallery() !== undefined;
  return (
    <>
      {making ? null : tab === 'sentinels' ? (
        <Tip label="Say what it should do; it sets itself up" keys={shortcutKeys('page-new')}>
          <Button variant="primary" size="small" icon="plus" onClick={() => a.openNew(scope && !scope.startsWith(ON_FACTORY) ? scope : undefined)}>
            New Sentinel
          </Button>
        </Tip>
      ) : dashboard ? (
        <Button variant="primary" size="small" icon="plus" aria-pressed={adding} onClick={() => (adding ? closeGallery() : openGallery(dashboard))}>
          Add Widgets
        </Button>
      ) : null}
    </>
  );
}

/** The dashboards: tiles only, each fed by a step of a sentinel. */
function Dashboards({ state, board, go }: { state: SentinelState; board: string | undefined; go: Go }) {
  const a = useSentinelActions();
  // None named: the one you looked at last.
  const current = state.dashboards?.find((d) => d.id === (board ?? lastDashboard())) ?? state.dashboards?.[0];
  useEffect(() => {
    showDashboard(current?.id);
    return () => showDashboard(undefined);
  }, [current?.id]);
  return (
    <>
      <NeedsYou needs={needsOf(state)} a={a} most={NEEDS_FIRST} onAll={() => go('sentinels')} />
      <Board {...(current ? { id: current.id } : {})} onPick={(id) => go('dashboards', id)} />
      <RemoteDashboards />
    </>
  );
}

function Lived({ state: all, scope, setScope }: { state: SentinelState; scope: string | undefined; setScope: (s: string | undefined) => void }) {
  const allProjects = useApp((st) => st.projects);
  const projects = useMemo(() => allProjects.filter((p) => p.root && !p.error), [allProjects]);
  const a = useSentinelActions();
  const folder = useRunsFolder();
  const now = useClock(true, 30_000);
  const [query, setQuery] = useState('');
  const find = useRef<HTMLInputElement>(null);

  // ⌘F finds, ⌘N makes a sentinel (in this project when one is picked).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || currentSheet()) return;
      const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="combobox"], [role="dialog"]');
      if (isShortcut('page-filter', e) && !typing) {
        e.preventDefault();
        find.current?.focus();
        find.current?.select();
      } else if (isShortcut('page-new', e) && (!typing || e.metaKey || e.ctrlKey || e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        a.openNew(scope);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [scope]);

  const worksIn = (x: Sentinel): readonly string[] => projectsOf(x, projects);
  const scopes = scopesOf(all.items, projects, worksIn);
  // A project that no longer has sentinels falls back to all of them.
  const here = scopes.find((x) => x.value === scope) ?? scopes[0]!;
  const scoped = here.value;
  // What the switch picked: a project's, with every sentinel that works in it on some step.
  const state: SentinelState = scoped ? { ...all, items: all.items.filter((x) => (scoped === MAC_SCOPE ? !x.from && !worksIn(x).length : inScope(x, scoped) || worksIn(x).includes(scoped))) } : all;
  const shown = filterSentinels(state.items, { show: 'all', query });
  // A sentinel on a computer: its runs folder in your editor over Remote-SSH, else its path copied (BLG-852).
  const runsFolder = useOpenFolderLabel('Open the Runs Folder', 'Copy the Runs Folder’s Path');
  const more: ActionItem[] = [
    {
      label: 'Run at Once',
      icon: 'claude',
      submenu: Array.from({ length: MAX_RUN_AT_ONCE }, (_, i) => i + 1).map((n) => ({ label: n === 1 ? '1 at a time' : `${n} at once`, checked: state.runAtOnce === n, onSelect: () => void a.act(() => a.api.setRunAtOnce(n)) })),
      onSelect: () => undefined,
    },
    ...(folder ? [{ label: runsFolder, icon: 'folder' as const, hint: 'Each run’s outputs and report', onSelect: () => a.openFolder(folder) }] : []),
  ];
  return (
    <>
      <TellNew {...(scoped && scoped !== MAC_SCOPE && !scoped.startsWith(ON_FACTORY) ? { projectId: scoped } : {})} />
      <div className={s.bar}>
        <PickMenu<string>
          label="Project"
          choices={scopes.map((x) => ({
            value: x.value ?? ALL,
            label: x.label,
            hint: String(x.count),
            mark: x.value === undefined ? <Icon name="grid" size={14} /> : x.value.startsWith(ON_FACTORY) ? <Icon name="factory" size={14} /> : x.value === MAC_SCOPE ? <HereMark size={14} /> : <ProjectIcon id={x.value} name={x.label} size={16} />,
          }))}
          chosen={[scoped ?? ALL]}
          onPick={(v) => setScope(v === ALL ? undefined : v)}
        >
          <button type="button" className={s.pick} aria-label={`Project: ${here.label}`}>
            {scoped?.startsWith(ON_FACTORY) ? <Icon name="factory" size={14} /> : scoped && scoped !== MAC_SCOPE ? <ProjectIcon id={scoped} name={here.label} size={16} /> : scoped === MAC_SCOPE ? <HereMark size={14} /> : <Icon name="grid" size={14} />}
            <span>{here.label}</span>
            <span className={s.count}>{here.count}</span>
            <Icon name="chevronDown" size={10} />
          </button>
        </PickMenu>
        <label className={s.find}>
          <Icon name="search" size={12} />
          <input
            ref={find}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a sentinel"
            aria-label="Find a sentinel"
            onKeyDown={(e) => {
              if (e.key === 'Escape') (setQuery(''), (e.target as HTMLInputElement).blur());
            }}
          />
        </label>
        <span className={s.grow} />
        <ActionsDropdown items={more}>
          <IconButton size="small" icon="more" label="More for Sentinel" />
        </ActionsDropdown>
      </div>

      <section aria-label="Watching">
        {!shown.length ? (
          <div className={s.nothing}>{query ? `Nobody called “${query}”${scoped ? ` in ${here.label}` : ''}.` : `No sentinels in ${here.label}.`}</div>
        ) : (
          <Pod items={shown} state={all} now={now} projects={projects} />
        )}
      </section>
      {query ? null : <RunStrip state={state} now={now} a={a} />}
      {query ? null : <SharedByTeam />}
      {query ? null : (
        <div className={s.cover}>
          <CoverSetting />
        </div>
      )}
      {/* Sentinels and dashboards on your computers (BLG-785). */}
      <RemoteSentinels />
    </>
  );
}

/** Your computers' sentinels, tagged. */
function RemoteSentinels() {
  const sources = useComputerSources();
  // A factory's are in your own list (they're copied here), and what teammates share is one folded line.
  const sentinels = useMemo(
    () => [
      ...remoteSentinels(sources).map((t) => ({ ...t, item: { id: t.item.id, title: t.item.name, sub: [t.item.project, t.item.paused ? 'paused' : undefined].filter(Boolean).join(' · '), page: { kind: 'sentinel_page' as const, id: t.item.id } } })),
    ],
    [sources],
  );
  return <RemoteList title="Sentinels on your computers" rows={sentinels} />;
}

function RemoteDashboards() {
  const sources = useComputerSources();
  const dashboards = useMemo(() => remoteDashboards(sources).map((t) => ({ ...t, item: { id: t.item.id, title: t.item.name, page: { kind: 'dashboard' as const, id: t.item.id } } })), [sources]);
  return <RemoteList title="Dashboards on your computers" rows={dashboards} />;
}
