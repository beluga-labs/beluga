import { ProjectMark } from '../components/ProjectMark';
import { router, useLocalSearchParams } from 'expo-router';
import { Activity, ArrowUp, Camera, ChevronDown, Folder, Laptop, ListChecks, MessageCircleQuestion, MessageSquare, Mic, Plus, Search, Sparkles, Square, Workflow, X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, ScrollView, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, withSpring } from 'react-native-reanimated';
import { AgentChoice, type PickedAgent } from '../components/AgentChoice';
import { RunsOnRow, runsOnOptions } from '../components/Computers';
import { AttachmentStrip } from '../components/Composer';
import { convHref } from '../components/Conv';
import { Options } from '../components/Options';
import { Sheet } from '../components/Sheet';
import { Avatar, haptic, IconBadge, Press, T, type Tone, toneBg, toneInk } from '../components/ui';
import { agentPicksSupported } from '../lib/agent-picks';
import { useComputers, useView, useViewAt, useComputerWords } from '../lib/hooks';
import { kv } from '../lib/kv';
import { type Call, calls } from '../lib/link/calls';
import { type HomeView, type PeopleView, type Topic, type WorkView, isMacTopic } from '../lib/link/protocol';
import { upload, useAttachments } from '../lib/pick';
import { sends } from '../lib/sends';
import { store } from '../lib/store';
import { appendSpoken } from '../lib/dictate';
import { color, spring } from '../lib/theme';
import { useVoice, voiceAvailable } from '../lib/voice';
import { VoiceButton, VoiceNote, VoiceStage, voiceActive } from '../components/Voice';

/**
 * The Ask button's sheet: write, attach photos and files, send. Where it goes is one pill: tap it to
 * pick Your Mac (first, and the default: your Claude for the whole Mac), a project, one of your
 * chats, or a friend's Claude. The answer comes back into that conversation, which opens.
 *
 * What another app shares with Beluga (app/share.tsx) comes here too, already attached: it opens on
 * where it goes, your chats first.
 *
 * In a project (1.5) it's what the Mac's project home offers, as three icon chips: a new worktree
 * with Claude on your words (the default; Plan first beside it is Claude Code's plan mode: it
 * proposes a plan before it acts), an Advanced plan (Beluga's Plans: milestones, tasks and what
 * waits on what, drafted for you to approve, then run on the board), or a question (read-only).
 *
 * The microphone beside Send writes down what you say while you say it (lib/voice.ts): each pause
 * is written down at once. ■ puts the words in the field to edit; ↑ sends them as you said them.
 *
 * With computers of yours (BLG-810), one row says where it runs, "Runs on This Mac ›", and its
 * sheet lists them with how each is: picking one lists its projects and starts the work there,
 * over that computer's own link, whether or not your Mac answers.
 */
type Target = { kind: 'mac'; topic: Topic; label: string } | { kind: 'project'; id: string; label: string; icon?: string; empty?: boolean } | { kind: 'conv'; topic: Topic; label: string; project?: string; icon?: string } | { kind: 'friend'; id: string; name: string; label: string };
const ICON: Record<Target['kind'], { Icon: typeof Folder; tone: Tone }> = { mac: { Icon: Laptop, tone: 'sky' }, project: { Icon: Folder, tone: 'butter' }, conv: { Icon: MessageSquare, tone: 'sky' }, friend: { Icon: Sparkles, tone: 'lavender' } };
const ASSISTANT: Topic = 'conv:mac:assistant';
/** Chats listed before you search (all that run now, and the newest up to this many). */
const RECENT_CHATS = 8;

/** How a project takes your words (BLG-69): a chat (its agent gets a worktree itself when it changes files), or a plan. */
type Mode = 'plan' | 'question';
const MODES: ReadonlyArray<{ mode: Mode; label: string; Icon: typeof Folder; tone: Tone; hint: string }> = [
  // A chat reads, and gets a worktree of its own when it needs to change files (as on the Mac).
  { mode: 'question', label: 'Chat', Icon: MessageCircleQuestion, tone: 'sky', hint: 'Fix the login redirect: it gets a worktree when it changes files' },
  { mode: 'plan', label: 'Advanced plan', Icon: Workflow, tone: 'butter', hint: 'Add sign-in with passkeys: milestones and tasks to approve' },
];

export default function Ask() {
  const w = useComputerWords();
  const params = useLocalSearchParams<{ friend?: string; topic?: string; text?: string; to?: string; how?: string; voice?: string }>();
  // A start that didn't go gives its words and files back (and where they were going); a share leaves what it brought.
  const [back] = useState(() => (params.text !== undefined ? { text: params.text, target: params.to, how: params.how } : sends.draft));
  const shared = back && 'shared' in back && back.shared === true;
  const [visible, setVisible] = useState(true);
  // Runs on (BLG-810): This Mac (none) or one of your computers, the last pick kept while it's still yours.
  const computers = useComputers();
  const [runsOn, setRunsOn] = useState<string | undefined>(() => kv.get<string>('runs-on') || undefined);
  const [choosing, setChoosing] = useState(false);
  const onComputer = computers.find((c) => c.computer.id === runsOn);
  const on = onComputer?.computer.id;
  const can = (what: Parameters<typeof store.supports>[0]): boolean => (on ? store.supportsOn(on, what) : store.supports(what));
  const work = useViewAt<WorkView>(on, 'work');
  const home = useViewAt<HomeView>(on, 'home');
  const people = useView<PeopleView>('people');
  const [text, setText] = useState(back?.text ?? '');
  useEffect(() => void (sends.draft = undefined), []);
  // iOS: the keyboard comes once the sheet is up. Focused while the sheet was still being presented, the
  // keyboard's lift was measured too early and the sheet stayed under the keyboard.
  const field = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (Platform.OS !== 'ios' || params.voice) return;
    const t = setTimeout(() => field.current?.focus(), 350);
    return () => clearTimeout(t);
  }, []);
  const files = useAttachments(back && 'files' in back ? back.files : undefined);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(shared === true);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<Mode>(() => MODES.find((m) => m.mode === back?.how)?.mode ?? 'question');
  // Who works an advanced plan's milestones and tasks (BLG-498): none is your default agent.
  const [agent, setAgent] = useState<PickedAgent | undefined>();
  // Sent only to a Mac that takes it (SINCE.workAgents); an older one starts with your default.
  const picked = agent && (on ? can('workAgents') : agentPicksSupported()) ? agent : undefined;
  // An older Mac (before 1.5) has neither Your Mac nor worktrees and plans from here.
  const modes = can('askModes');
  // Speaking (BLG-161): ■ puts the words in the box to edit; ↑ sends them as you said them, once written down.
  const said = useRef<(words: string) => void>(() => {});
  const voice = useVoice({ text: (words) => setText((t) => appendSpoken(t, words)), send: (words) => said.current(words) });
  // Opened by the dock's microphone: it listens at once.
  useEffect(() => {
    if (params.voice && voiceAvailable()) voice.start();
  }, []);
  const speaking = voice.view.phase === 'listening' || voice.view.phase === 'writing' || (voice.view.phase === 'getting' && voice.view.kept === true);

  const targets = useMemo<Target[]>(() => {
    const t: Target[] = [];
    // Your Mac: the chat open on the Mac (it has tabs since BLG-102); its other chats working now are below, by their names.
    const mac = home?.data.assistant?.topic && isMacTopic(home.data.assistant.topic) ? home.data.assistant.topic : ASSISTANT;
    if (can('assistant')) t.push({ kind: 'mac', topic: mac, label: home?.data.assistant?.title?.split(' · ')[0] || (onComputer?.computer.name ?? w.Your) });
    // Only your own projects take a new chat: not the room, a friend's shared project or "Asked of
    // friends" (views.ts groups those under 'room', 'shared:…' and 'asked').
    for (const p of work?.data.projects ?? []) if (p.id !== 'room' && p.id !== 'asked' && !p.id.startsWith('shared:')) t.push({ kind: 'project', id: p.id, label: p.name, ...(p.icon ? { icon: p.icon } : {}), ...(p.conversations.length ? {} : { empty: true }) });
    // Your chats: what runs now, then the newest.
    const chats = (work?.data.projects ?? []).filter((p) => p.id !== 'room' && p.id !== 'asked' && !p.id.startsWith('shared:')).flatMap((p) => p.conversations.filter((c) => !c.worktreeOf));
    const listed = new Set<Topic>([mac]);
    for (const c of [...(home?.data.running ?? []), ...chats.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))]) if (!listed.has(c.topic) && listed.add(c.topic)) t.push({ kind: 'conv', topic: c.topic, label: c.title, ...(c.project ? { project: c.project } : {}), ...(c.icon ? { icon: c.icon } : {}) });
    // Friends are asked from your Mac (with it closed, from another computer of yours: BLG-850).
    if (!on) for (const p of people?.data.people ?? []) if (p.presence !== 'offline') t.push({ kind: 'friend', id: p.peerId, name: p.name, label: `${p.name}'s agent` });
    return t;
  }, [work, home, people, on]);
  const [sel, setSel] = useState<string | undefined>();
  const keyOf = (t: Target): string => (t.kind === 'conv' || t.kind === 'mac' ? t.topic : `${t.kind}:${t.id}`);
  useEffect(() => {
    // Wait for the list the default comes from (projects, unless aimed at a friend or a conversation).
    if (sel || !targets.length || (!params.friend && !params.topic && !work)) return;
    const again = back?.target ? targets.find((t) => keyOf(t) === back.target) : undefined;
    const want =
      again ??
      (params.friend
        ? targets.find((t) => t.kind === 'friend' && t.id === params.friend)
        : params.topic
          ? targets.find((t) => (t.kind === 'conv' || t.kind === 'mac') && t.topic === params.topic)
          : (targets.find((t) => t.kind === 'mac') ?? targets.find((t) => t.kind === 'project')));
    setSel(keyOf(want ?? targets[0]!));
  }, [targets]);
  const target = targets.find((t) => keyOf(t) === sel);
  /** What a project does with your words: a chat or a plan (only a chat before 1.5). */
  // Files go with a chat or a message; a plan starts from your words. So with files it's a chat, and a friend's agent isn't offered.
  const attached = files.list;
  const how: Mode = target?.kind === 'project' && modes && !attached.length ? mode : 'question';
  const canAttach = target?.kind !== 'friend' && how !== 'plan';
  const ready = Boolean(target && (text.trim() || attached.length));

  const close = () => {
    setVisible(false);
    setTimeout(() => (router.canGoBack() ? router.back() : router.replace('/')), 230);
  };

  const send = (spoken?: string) => {
    const words = (spoken !== undefined ? appendSpoken(text, spoken) : text).trim();
    if (!(words || attached.length) || !target) return;
    haptic.commit();
    // The files go first (`put`), then the message names them in order: all after the sheet has closed.
    const make = (c: (files: string[]) => Call): Call | (() => Promise<Call>) => (attached.length ? async () => c(await upload(attached, on)) : c([]));
    const opts = { files: attached, ...(on ? { on } : {}) };
    // Shown at once, confirmed by the Mac (lib/sends.ts): a message in its conversation, a start on its own screen.
    let href: string;
    if (target.kind === 'conv' || target.kind === 'mac') {
      sends.message(target.topic, words, make((files) => calls.send(target.topic, words, files)), opts);
      href = convHref(target.topic, on);
    } else {
      const kind = target.kind === 'friend' ? 'friend' : how;
      const call =
        target.kind === 'friend'
          ? make(() => calls.askPerson(target.id, target.name, words))
          : how === 'plan'
            ? make(() => planCall(target.id, words, agent))
            : make((files) => calls.ask(target.id, words, files));
      const id = sends.start({ kind, label: target.label, target: keyOf(target), ...(target.kind === 'project' ? { project: target.label, ...(target.icon ? { icon: target.icon } : {}) } : {}) }, words, call, opts);
      href = `/starting/${id}`;
    }
    setVisible(false);
    setTimeout(() => {
      (router.canGoBack() ? router.back() : router.replace('/'));
      setTimeout(() => router.push(href as never), 60);
    }, 200);
  };

  said.current = (words) => send(words);

  const mark = (t: Target, size: number) => (t.kind === 'friend' ? <Avatar name={t.name} size={size} /> : t.kind === 'project' ? <ProjectMark name={t.label} icon={t.icon} size={size} /> : t.kind === 'conv' && t.project ? <ProjectMark name={t.project} icon={t.icon} size={size} /> : <IconBadge Icon={ICON[t.kind].Icon} tone={ICON[t.kind].tone} size={size} />);
  const projectGroup = { title: 'New in a project', kind: 'project' } as const;
  const chatGroup = { title: 'Add to a conversation', kind: 'conv' } as const;
  const groups: readonly { title: string; kind: Target['kind'] }[] = [
    // Your Mac is its own row, first: no heading over it.
    { title: '', kind: 'mac' },
    ...(shared ? [chatGroup, projectGroup] : [projectGroup, chatGroup]),
    ...(attached.length ? [] : [{ title: "A friend's agent", kind: 'friend' } as const]),
  ];
  const q = query.trim().toLowerCase();
  /** A group's rows: what matches the search, or without one all but the older chats. */
  const rowsOf = (kind: Target['kind']): Target[] => {
    const all = targets.filter((t) => t.kind === kind);
    if (q) return all.filter((t) => t.label.toLowerCase().includes(q) || (t.kind === 'conv' && t.project?.toLowerCase().includes(q)));
    return kind === 'conv' ? all.slice(0, Math.max(RECENT_CHATS, home?.data.running.length ?? 0)) : all;
  };

  return (
    <>
      <Sheet visible={visible} onDismiss={close}>
        <View style={{ paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <T v="title" numberOfLines={1} style={{ flex: 1, fontSize: 22 }}>
            {picking && attached.length ? 'Send to' : onComputer ? `Ask ${onComputer.computer.name}` : `Ask ${w.your}`}
          </T>
          <Press onPress={close} accessibilityLabel="Close" hitSlop={10} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken }}>
            <X color={color.text2} size={17} />
          </Press>
        </View>

        {picking ? (
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(120)}>
            <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
              <AttachmentStrip files={attached} onRemove={files.remove} />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, height: 42, paddingHorizontal: 14, borderRadius: 21, backgroundColor: color.sunken }}>
                <Search color={color.text3} size={16} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search your chats and projects"
                  placeholderTextColor={color.text3}
                  accessibilityLabel="Search your chats and projects"
                  style={{ flex: 1, color: color.text, fontSize: 16, paddingVertical: 0, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                />
              </View>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 380 }} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8 }}>
              {q && !groups.some((g) => rowsOf(g.kind).length) ? (
                <T v="callout" style={{ textAlign: 'center', paddingVertical: 24 }}>
                  Nothing by that name.
                </T>
              ) : null}
              {groups.map((g) => {
                const list = rowsOf(g.kind);
                if (!list.length) return null;
                return (
                  <View key={g.kind} style={{ marginTop: 8 }}>
                    {g.title ? (
                      <T v="eyebrow" style={{ paddingHorizontal: 10, marginBottom: 4 }}>
                        {g.title}
                      </T>
                    ) : null}
                    {list.map((t) => (
                      <Press
                        key={keyOf(t)}
                        scaleTo={0.98}
                        onPress={() => {
                          setSel(keyOf(t));
                          setPicking(false);
                          setQuery('');
                        }}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, paddingHorizontal: 10, borderRadius: 14, backgroundColor: keyOf(t) === sel ? color.sunken : 'transparent' }}
                      >
                        {mark(t, 32)}
                        <View style={{ flex: 1 }}>
                          <T v="body" numberOfLines={1}>
                            {t.label}
                          </T>
                          {(t.kind === 'project' && t.empty) || (t.kind === 'conv' && t.project) ? (
                            <T v="caption" numberOfLines={1}>
                              {t.kind === 'conv' ? t.project : 'No conversations yet'}
                            </T>
                          ) : null}
                        </View>
                      </Press>
                    ))}
                  </View>
                );
              })}
            </ScrollView>
          </Animated.View>
        ) : (
          <View>
            <View style={{ paddingHorizontal: 20, paddingTop: 10 }}>
              {voiceActive(voice.view) ? (
                // While it records, the stage is the field: the blob, and the words landing where they'll stay.
                <VoiceStage voice={voice} before={text} minHeight={92} maxHeight={200} />
              ) : (
                <TextInput
                  ref={field}
                  autoFocus={Platform.OS !== 'ios' && !params.voice}
                  value={text}
                  onChangeText={setText}
                  multiline
                  placeholder={target?.kind === 'friend' ? `What should ${target.name}'s agent do?` : target?.kind === 'project' && modes ? MODES.find((m) => m.mode === how)!.hint : target?.kind === 'mac' ? 'Take a screenshot and send it to me' : 'Run the tests and send me a screenshot'}
                  placeholderTextColor={color.text3}
                  style={{ color: color.text, fontSize: 19, lineHeight: 26, minHeight: 92, maxHeight: 200, textAlignVertical: 'top', ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                />
              )}
              <AttachmentStrip files={attached} onRemove={files.remove} />
              <VoiceNote voice={voice} />
            </View>
            {target?.kind === 'mac' && !text && !attached.length && !voiceActive(voice.view) ? <QuickAsks onAsk={(words) => send(words)} /> : null}
            {target?.kind === 'project' && modes && !attached.length ? <ModeChips mode={mode} onMode={setMode} agent={agent} onAgent={setAgent} /> : null}
            {computers.length ? <RunsOnRow on={onComputer} onPress={() => setChoosing(true)} /> : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 10 }}>
              <Press onPress={() => setPicking(true)} accessibilityLabel="Where it goes" style={{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingLeft: 6, paddingRight: 12, borderRadius: 22, backgroundColor: color.sunken }}>
                {target ? mark(target, 32) : null}
                <T v="callout" c={color.text} numberOfLines={1} style={{ fontWeight: '600', flexShrink: 1 }}>
                  {target?.label ?? 'Where'}
                </T>
                <ChevronDown color={color.text2} size={16} />
              </Press>
              {!canAttach ? null : (
              <Press onPress={() => (Keyboard.dismiss(), setAdding(true))} disabled={files.full} accessibilityLabel="Add photos or files" style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: color.sunken, opacity: files.full ? 0.4 : 1 }}>
                <Plus color={color.text2} size={21} />
              </Press>
              )}
              <View style={{ flex: 1 }} />
              {voiceAvailable() ? (
                <VoiceButton
                  voice={voice}
                  onPress={() => {
                    const p = voice.view.phase;
                    if (p === 'off') return void (haptic.tap(), voice.start());
                    haptic.commit();
                    if (p === 'listening') voice.finish('edit');
                    else voice.cancel();
                  }}
                />
              ) : null}
              <Press
                disabled={!ready && !speaking}
                onPress={() => (speaking ? (haptic.commit(), voice.finish('send')) : send())}
                accessibilityLabel={speaking ? 'Send it as you said it' : 'Send'}
                style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: ready || speaking ? color.primary : color.sunken }}
              >
                <ArrowUp color={ready || speaking ? color.onPrimary : color.text3} size={22} strokeWidth={2} />
              </Press>
            </View>
          </View>
        )}
      </Sheet>
      <Options window visible={adding} onClose={() => setAdding(false)} title="Add" options={files.options} />
      <Options
        window
        visible={choosing}
        onClose={() => setChoosing(false)}
        title="Runs on"
        options={runsOnOptions(computers, (id) => {
          setRunsOn(id);
          kv.set('runs-on', id ?? '');
          // Where it goes is that computer's now: its projects, its assistant.
          setSel(undefined);
        })}
      />
    </>
  );
}

/** What people ask their computer most, one tap each: it goes at once, and the answer opens. */
const QUICK = [
  { label: 'Screenshot', Icon: Camera, ask: 'Take a screenshot and send it to me' },
  { label: 'What’s running?', Icon: Activity, ask: 'What is running now, and is anything stuck?' },
  { label: 'What got done today?', Icon: ListChecks, ask: 'What got done today, in a few lines?' },
] as const;
function QuickAsks({ onAsk }: { readonly onAsk: (words: string) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingTop: 8 }}>
      {QUICK.map((q) => (
        <Press key={q.label} onPress={() => onAsk(q.ask)} accessibilityLabel={q.ask} style={{ flexDirection: 'row', alignItems: 'center', gap: 7, height: 38, paddingHorizontal: 13, borderRadius: 19, backgroundColor: color.sunken }}>
          <q.Icon color={color.text2} size={16} />
          <T v="callout" c={color.text} style={{ fontWeight: '500' }}>
            {q.label}
          </T>
        </Press>
      ))}
    </ScrollView>
  );
}

/** A new plan, with who works it when picked (plans.create takes `agent` from 1.34; an older Mac, just the goal). */
function planCall(project: string, goal: string, agent: PickedAgent | undefined): Call {
  const c = calls.createPlan(project, goal) as Call<'plans.create'>;
  if (!agent || !agentPicksSupported()) return c as unknown as Call;
  return { ...c, args: [{ ...c.args[0], agent }] } as Call<'plans.create'> as unknown as Call;
}

/**
 * A project's ways in, as icon chips (as the Mac's project home offers them): a chat, or an advanced
 * plan (wrapping on a narrow phone, so the send row keeps only where it goes, the +, the mic and send).
 * Who works an advanced plan (BLG-498) sits beside them the same way: Your agent unless you pick another.
 */
function ModeChips({ mode, onMode, agent, onAgent }: { readonly mode: Mode; readonly onMode: (m: Mode) => void; readonly agent: PickedAgent | undefined; readonly onAgent: (a: PickedAgent | undefined) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 10 }}>
      {MODES.map((m) => {
        const on = m.mode === mode;
        return (
          <Press
            key={m.mode}
            onPress={() => (haptic.tap(), onMode(m.mode))}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={m.label}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 10, borderRadius: 17, backgroundColor: on ? toneBg(m.tone) : color.sunken }}
          >
            <m.Icon color={on ? toneInk(m.tone) : color.text2} size={15} strokeWidth={1.9} />
            <T v="caption" c={on ? toneInk(m.tone) : color.text2} style={{ fontWeight: '700' }}>
              {m.label}
            </T>
          </Press>
        );
      })}
      {mode !== 'question' && agentPicksSupported() ? <AgentChoice value={agent} onChange={onAgent} /> : null}
    </View>
  );
}

