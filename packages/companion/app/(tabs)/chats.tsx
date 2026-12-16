import { router } from 'expo-router';
import { AlarmClock, Check, Folder, Inbox, Laptop, Plus, Search, SquarePen, Sun, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentMarkIcon, agentMark } from '../../components/AgentMark';
import { AgentDots, NotOnPrChip, StepTicker, convHref, notOnPrWords, statusIcon } from '../../components/Conv';
import { ComputersWork } from '../../components/Computers';
import { MacChatsSheet, newMacChat } from '../../components/MacChats';
import { type Option, Options } from '../../components/Options';
import { ProjectMark } from '../../components/ProjectMark';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { Card, FoldHead, Hairline, IconBadge, Press, T, haptic } from '../../components/ui';
import { ago, useComputerWords, useFolded, useSupports, useView } from '../../lib/hooks';
import { type Call, calls } from '../../lib/link/calls';
import type { ConvSummary, HomeView, WorkView } from '../../lib/link/protocol';
import { store } from '../../lib/store';
import { nestRows } from '../../lib/thread-rows';
import { categorySections, settledWords, triageOptions, whenWords } from '../../lib/triage';
import { remindPresets } from '../../../../src/shared/remind';
import { color, TAB_BAR_H } from '../../lib/theme';

type Project = WorkView['projects'][number];

/** A filter chip: everything, what needs you, what works, or one project. */
type Filter = { readonly kind: 'all' } | { readonly kind: 'needs' } | { readonly kind: 'working' } | { readonly kind: 'project'; readonly id: string };

const CHILD_INDENT = 18;
/** Your Mac's chats shown at the top before "All N" opens the rest. */
const MAC_ROWS = 3;

/** The folded lists under the Inbox, in order. */
const FOLDED_SECTIONS = [
  { key: 'working', label: 'Working' },
  { key: 'snoozed', label: 'Later' },
  { key: 'settled', label: 'Settled' },
] as const;

/**
 * Chats: every conversation with your agents, like a messages inbox. Your Mac's own chats on top,
 * then a search and filter chips, then the projects' chats (by project, or the Mac's Inbox,
 * Working, Later and Settled when it sorts them). A long-press settles or snoozes a chat.
 */
export default function Chats() {
  const w = useComputerWords();
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const fold = useFolded('work');
  // Listed here is open, as these start folded.
  const opened = useFolded('work-categories');
  const [sheet, setSheet] = useState<ConvSummary | undefined>();
  const [snoozing, setSnoozing] = useState<ConvSummary | undefined>();
  const [macOpen, setMacOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const work = useView<WorkView>('work');
  const home = useView<HomeView>('home');
  const canSort = useSupports('triage');
  const many = useSupports('macChats');
  const projects = work?.data.projects ?? [];
  const sections = canSort && work?.data.categories ? categorySections(projects, work.data.inboxNewChats) : undefined;
  const macChats = home?.data.macChats?.length ? home.data.macChats : home?.data.assistant ? [home.data.assistant] : [];
  const all = useMemo(() => projects.flatMap((p) => p.conversations), [projects]);
  const q = query.trim().toLowerCase();
  // A search or a chip shows one flat list, newest first; "All" with no search keeps the groups.
  const flat = q || filter.kind !== 'all' ? all.filter((c) => matches(c, q) && passes(c, filter)).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)) : undefined;
  const needsCount = all.filter((c) => c.needsYou).length;
  const workingCount = all.filter((c) => c.status === 'working').length;

  const rows = (list: readonly ConvSummary[], showProject = false) => (
    <Card style={{ marginHorizontal: 16, marginTop: 6, overflow: 'hidden' }}>
      {nestRows(list).map(({ conv: c, depth }, i) => (
        <View key={c.topic} style={{ paddingLeft: depth * CHILD_INDENT }}>
          {i ? <Hairline style={{ marginLeft: 58 }} /> : null}
          <ChatRow c={c} showProject={showProject} onLongPress={sections && triageOptions(c).length ? () => setSheet(c) : undefined} />
        </View>
      ))}
    </Card>
  );
  // A group that is not a project (asked of friends, the room) has nothing to start: empty, it doesn't show.
  const special = (p: Project) => p.id === 'asked' || p.id === 'room';
  const project = (p: Project) => (special(p) && !p.conversations.length ? null : (
    <View key={p.id}>
      <FoldHead
        folded={fold.folded(p.id)}
        onToggle={() => fold.toggle(p.id)}
        lead={special(p) ? <Folder color={color.text3} size={18} /> : <ProjectMark name={p.name} icon={p.icon} size={22} />}
        label={p.name}
        {...(p.conversations.length ? { count: p.conversations.length } : {})}
      />
      {fold.folded(p.id) ? null : p.conversations.length ? (
        rows(p.conversations)
      ) : (
        <Card style={{ marginHorizontal: 16, marginTop: 6 }}>
          {/* A project with nothing in it yet (just added): one tap to start its first worktree. */}
          <Press onPress={() => router.push({ pathname: '/ask', params: { text: '', to: `project:${p.id}`, how: 'worktree' } })} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
            <IconBadge Icon={Plus} tone="plain" size={30} />
            <View style={{ flex: 1 }}>
              <T v="body" style={{ fontWeight: '500' }}>
                No chats yet
              </T>
              <T v="caption">Start the first one here</T>
            </View>
          </Press>
        </Card>
      )}
    </View>
  ));

  return (
    <Screen>
      <Header
        scrolled={scrolled}
        title="Chats"
        at={work?.at}
        right={
          many ? (
            <Press onPress={() => newMacChat()} accessibilityLabel={`New chat on ${w.your}`} hitSlop={8} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken }}>
              <SquarePen color={color.text2} size={18} />
            </Press>
          ) : undefined
        }
      />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingTop: 4, paddingBottom: TAB_BAR_H + insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <SearchField value={query} onChange={setQuery} />
        <FilterChips projects={projects} value={filter} onChange={setFilter} needs={needsCount} working={workingCount} />

        {flat ? (
          <Animated.View entering={FadeIn.duration(160)} style={{ marginTop: 8 }}>
            {flat.length ? (
              rows(flat, filter.kind !== 'project')
            ) : (
              <T v="callout" style={{ paddingHorizontal: 20, paddingTop: 24, textAlign: 'center' }}>
                {q ? `No chat matches “${query.trim()}”.` : filter.kind === 'needs' ? 'Nothing needs you.' : filter.kind === 'working' ? 'No agent is working right now.' : 'No chats in this project yet.'}
              </T>
            )}
          </Animated.View>
        ) : (
          <Animated.View entering={FadeIn.duration(160)} style={{ gap: 8, marginTop: 8 }}>
            {macChats.length ? (
              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 4, minHeight: 32 }}>
                  <T v="callout" c={color.text} style={{ flex: 1, fontWeight: '600' }}>
                    {w.Your}
                  </T>
                  {many && macChats.length > MAC_ROWS ? (
                    <Press onPress={() => setMacOpen(true)} hitSlop={8}>
                      <T v="callout" c={color.info} style={{ fontWeight: '600' }}>
                        {`All ${macChats.length}`}
                      </T>
                    </Press>
                  ) : null}
                </View>
                <Card style={{ marginHorizontal: 16, marginTop: 6, overflow: 'hidden' }}>
                  {macChats.slice(0, MAC_ROWS).map((c, i) => (
                    <View key={c.topic}>
                      {i ? <Hairline style={{ marginLeft: 58 }} /> : null}
                      <ChatRow c={c} mac onLongPress={many ? () => setMacOpen(true) : undefined} />
                    </View>
                  ))}
                </Card>
              </View>
            ) : null}
            {sections ? (
              <>
                {sections.active.map(project)}
                {FOLDED_SECTIONS.map(({ key, label }) =>
                  sections[key].length ? (
                    <View key={key}>
                      <FoldHead folded={!opened.folded(key)} onToggle={() => opened.toggle(key)} label={label} count={sections[key].length} />
                      {opened.folded(key) ? rows(sections[key], true) : null}
                    </View>
                  ) : null,
                )}
              </>
            ) : (
              projects.map(project)
            )}
            {!work ? (
              <T v="callout" style={{ paddingHorizontal: 20 }}>
                Loading chats…
              </T>
            ) : null}
            <ComputersWork />
          </Animated.View>
        )}
      </ScrollView>
      <Options window visible={Boolean(sheet)} onClose={() => setSheet(undefined)} {...(sheet ? { title: sheet.title } : {})} options={sheet ? sheetOptions(sheet, () => setSnoozing(sheet)) : []} />
      <Options window visible={Boolean(snoozing)} onClose={() => setSnoozing(undefined)} title="Remind me" options={snoozing ? presetOptions(snoozing) : []} />
      <MacChatsSheet window visible={macOpen} onClose={() => setMacOpen(false)} />
    </Screen>
  );
}

/** A search over titles, projects and last lines. */
function SearchField({ value, onChange }: { readonly value: string; readonly onChange: (v: string) => void }) {
  return (
    <View style={{ marginHorizontal: 16, height: 40, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, backgroundColor: color.sunken }}>
      <Search color={color.text3} size={17} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search chats"
        placeholderTextColor={color.text3}
        returnKeyType="search"
        autoCorrect={false}
        clearButtonMode="never"
        accessibilityLabel="Search chats"
        style={{ flex: 1, height: 40, fontSize: 16, color: color.text, outlineStyle: 'none' } as object}
      />
      {value ? (
        <Press onPress={() => onChange('')} accessibilityLabel="Clear the search" hitSlop={10} style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: color.hairlineStrong }}>
          <X color={color.card} size={13} strokeWidth={2.4} />
        </Press>
      ) : null}
    </View>
  );
}

/** All · Needs you · Working · each project: one tap narrows the list, a second tap on it goes back to All. */
function FilterChips({ projects, value, onChange, needs, working }: { readonly projects: readonly Project[]; readonly value: Filter; readonly onChange: (f: Filter) => void; readonly needs: number; readonly working: number }) {
  const same = (f: Filter) => f.kind === value.kind && (f.kind !== 'project' || (value.kind === 'project' && value.id === f.id));
  const chip = (key: string, f: Filter, label: string, lead?: React.ReactNode, count?: number) => {
    const on = same(f);
    return (
      <Press
        key={key}
        onPress={() => (haptic.tap(), onChange(on && f.kind !== 'all' ? { kind: 'all' } : f))}
        haptics={false}
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={count ? `${label}, ${count}` : label}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: on ? color.primary : color.card, borderWidth: on ? 0 : StyleSheet.hairlineWidth * 2, borderColor: color.hairline }}
      >
        {lead}
        <T v="caption" c={on ? color.onPrimary : color.text} style={{ fontWeight: '600', fontSize: 13 }} numberOfLines={1}>
          {label}
        </T>
        {count ? (
          <T v="caption" c={on ? color.onPrimary : color.text3} style={{ fontWeight: '600', fontSize: 12, fontVariant: ['tabular-nums'] }}>
            {count}
          </T>
        ) : null}
      </Press>
    );
  };
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0, marginTop: 10 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingVertical: 2 }}>
      {chip('all', { kind: 'all' }, 'All')}
      {chip('needs', { kind: 'needs' }, 'Needs you', undefined, needs)}
      {chip('working', { kind: 'working' }, 'Working', undefined, working)}
      {projects
        .filter((p) => p.id !== 'asked' && p.id !== 'room')
        .map((p) => chip(`p:${p.id}`, { kind: 'project', id: p.id }, p.name, <ProjectMark name={p.name} icon={p.icon} size={16} />))}
    </ScrollView>
  );
}

/**
 * One chat, as a messages inbox shows it: what it's doing as an icon, its title (bold while
 * unread), one line under it, the time on the right and what's new under the time.
 */
function ChatRow({ c, showProject = false, mac = false, onLongPress }: { readonly c: ConvSummary; readonly showProject?: boolean; readonly mac?: boolean; readonly onLongPress?: (() => void) | undefined }) {
  const st = statusIcon(c.needsYou ? 'waiting' : c.status);
  const working = c.status === 'working';
  const sub = [...triageWords(c), c.notOnPr ? notOnPrWords(c.notOnPr) : undefined, showProject ? c.project : undefined, c.needsYou ? 'Needs you' : undefined, c.fresh ? `${c.fresh} new ${c.fresh === 1 ? 'output' : 'outputs'}` : undefined].filter(Boolean).join(' · ');
  const line = sub || c.last || (mac ? 'Nothing asked yet' : '');
  const signal = c.notOnPr ? <NotOnPrChip gap={c.notOnPr} /> : c.agents ? <AgentDots count={c.agents} /> : c.unread ? <View accessibilityLabel={`${c.unread} unread`} style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color.info }} /> : null;
  return (
    <Press onPress={() => router.push(convHref(c.topic))} {...(onLongPress ? { onLongPress, delayLongPress: 350 } : {})} accessibilityLabel={[c.title, c.needsYou ? 'needs you' : working ? 'working' : undefined, c.unread ? `${c.unread} unread` : undefined].filter(Boolean).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 58 }}>
      <View>
        <IconBadge Icon={mac ? Laptop : st.Icon} tone={mac ? 'plain' : st.tone} size={30} />
        {c.shared ? <View accessible accessibilityLabel={`Shared with ${c.shared === 1 ? 'one person' : `${c.shared} people`}`} style={{ position: 'absolute', right: -2, bottom: -2, width: 10, height: 10, borderRadius: 5, backgroundColor: color.ok, borderWidth: 2, borderColor: color.card }} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <T v="body" numberOfLines={1} style={{ flex: 1, fontWeight: c.unread || c.needsYou ? '700' : '500' }}>
            {c.title}
          </T>
          <T v="caption" style={{ fontVariant: ['tabular-nums'] }}>
            {ago(c.lastAt)}
          </T>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 18 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            {working && c.last && !c.needsYou ? (
              <StepTicker step={c.last} size={12.5} />
            ) : (
              <T v="caption" numberOfLines={1} c={c.needsYou ? color.warn : undefined}>
                {line}
              </T>
            )}
          </View>
          {signal}
          {c.harness ? <AgentMarkIcon mark={agentMark(c.harness)} size={14} color={color.text3} muted /> : null}
        </View>
      </View>
    </Press>
  );
}

const matches = (c: ConvSummary, q: string): boolean => !q || [c.title, c.project, c.last].some((s) => s?.toLowerCase().includes(q));
const passes = (c: ConvSummary, f: Filter): boolean => (f.kind === 'needs' ? Boolean(c.needsYou) : f.kind === 'working' ? c.status === 'working' : f.kind === 'project' ? c.projectId === f.id || projectOf(c) === f.id : true);
/** An older Mac's summary has no project id; the topic's own prefix names it (`conv:<project>.<chat>`). */
const projectOf = (c: ConvSummary): string | undefined => /^conv:([^.:]+)\./.exec(c.topic)?.[1];

/** What a row says of its category (nothing without one). */
function triageWords(c: ConvSummary): readonly (string | undefined)[] {
  if (c.category === 'snoozed') return [c.snoozedUntil ? `Reminds you ${whenWords(c.snoozedUntil)}` : undefined];
  if (c.category === 'settled') return [settledWords(c.settledWhy)];
  return [c.back ? 'Back' : undefined];
}

function sheetOptions(c: ConvSummary, snooze: () => void): readonly Option[] {
  const all: Record<ReturnType<typeof triageOptions>[number], Option> = {
    settle: { Icon: Check, label: 'Settle', sub: 'Out of your inbox until something new happens', onPress: () => change(calls.settle(c.topic)) },
    snooze: { Icon: AlarmClock, label: 'Remind Me Later', sub: 'Quiet until a time you pick, then a reminder', onPress: snooze },
    wake: { Icon: Sun, label: 'Show Again Now', sub: 'Back to your inbox now, no reminder', onPress: () => change(calls.wake(c.topic)) },
    unsettle: { Icon: Inbox, label: 'Un-settle', sub: 'Back to your inbox', onPress: () => change(calls.unsettle(c.topic)) },
  };
  return triageOptions(c).map((o) => all[o]);
}

const presetOptions = (c: ConvSummary): readonly Option[] => remindPresets(Date.now()).map((p) => ({ Icon: AlarmClock, label: p.label, sub: whenWords(p.at), onPress: () => change(calls.snooze(c.topic, p.at)) }));

/** A category changes only while the Mac can answer: a queued reminder could come before it arrives. */
function change(call: Call): void {
  haptic.commit();
  void store.call(call, { queue: false }).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
}
