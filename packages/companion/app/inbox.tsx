import { router } from 'expo-router';
import { Bell, BellOff, CheckCheck, CircleCheck, GitPullRequest, Mail, MailOpen, MessageSquare, SquareTerminal, Trash2, TriangleAlert, Users } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { IconLike } from '../components/AgentMark';
import { answer, dangerOf, kindOf, mainOf, openDetail } from '../components/Needs';
import { Options } from '../components/Options';
import { ReachRow } from '../components/Reach';
import { Header, Screen, useScrolled } from '../components/Screen';
import { type SwipeLook, SwipeRow, useSwiped } from '../components/Triage';
import { Card, Hairline, IconBadge, More, Press, T, type Tone } from '../components/ui';
import { WhaleTail } from '../components/WhaleTail';
import { ago, type ShownNotice, useAllNeeds, useNotices, useView } from '../lib/hooks';
import { inbox } from '../lib/inbox';
import type { ShownNeed } from '../lib/link/needs';
import type { HomeView } from '../lib/link/protocol';
import { byDay, keyOfNotice, type NoticeKey } from '../lib/notice-rules';
import { prefs, setPrefs } from '../lib/notifications';
import { store } from '../lib/store';
import { color, elevation } from '../lib/theme';
import { topicHref } from '../lib/where';

/**
 * The inbox: what waits for you, answered right here, then what happened, today and earlier. The
 * same list as the computer's bell: clear or read one here and it's so there. Swipe left clears,
 * right marks read; a long press has the rest.
 */
export default function Inbox() {
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const home = useView<HomeView>('home');
  const needs = useAllNeeds(home?.data.needsYou);
  const { notices, at, known } = useNotices();
  const [more, setMore] = useState(false);
  const [whole, setWhole] = useState(false);
  // A few of what waits, so what happened stays in sight; the rest is one tap away.
  const shown = whole || needs.length <= WAITING_FIRST + 1 ? needs : needs.slice(0, WAITING_FIRST);
  const [held, setHeld] = useState<ShownNotice | undefined>();
  const { today, earlier } = byDay(notices, Date.now());
  const unread = notices.filter((n) => !n.read);
  // What only tells you something (its one way out is Got It or Not Now) goes with Clear all, as on the computer.
  const news = needs.filter((n) => n.actions.some((a) => a.method === 'needs.dismiss'));
  const heldKey = held ? keyOfNotice(held) : undefined;
  const list = (title: string, items: readonly ShownNotice[]) =>
    items.length ? (
      <Part title={title}>
        {items.map((n, i) => (
          <Animated.View key={`${n.on ?? ''}|${n.id}`} layout={LinearTransition.duration(180)}>
            {i ? <Hairline style={{ marginLeft: 56 }} /> : null}
            <SwipeRow left={CLEAR} right={n.read ? UNREAD : READ} onLeft={() => inbox.clear(n)} onRight={() => (n.read ? inbox.unread(n) : inbox.read(n))}>
              <NoticeRow n={n} onHold={() => setHeld(n)} />
            </SwipeRow>
          </Animated.View>
        ))}
      </Part>
    ) : null;
  return (
    <Screen>
      <Header scrolled={scrolled} back title="Notifications" at={at ?? home?.at} right={<More onPress={() => setMore(true)} label="Read all, clear all and settings" />} />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 8, paddingBottom: insets.bottom + 40, gap: 24 }}>
        <ReachRow />
        {needs.length ? (
          <Part title="Waiting for you">
            {shown.map((n, i) => (
              <Animated.View key={n.id} layout={LinearTransition.duration(180)}>
                {i ? <Hairline style={{ marginLeft: 56 }} /> : null}
                <SwipeRow left={DISMISS} onLeft={() => store.dismiss(n)}>
                  <WaitingRow n={n} />
                </SwipeRow>
              </Animated.View>
            ))}
            {shown.length < needs.length ? (
              <View>
                <Hairline />
                <Press onPress={() => setWhole(true)} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 13 }}>
                  <T v="callout" c={color.info} style={{ fontWeight: '600' }}>
                    {`Show ${needs.length - shown.length} more`}
                  </T>
                </Press>
              </View>
            ) : null}
          </Part>
        ) : null}
        {list('Today', today)}
        {list('Earlier', earlier)}
        {!needs.length && !notices.length ? (
          <Animated.View entering={FadeIn.duration(180)} style={{ alignItems: 'center', gap: 6, paddingHorizontal: 40, paddingVertical: 72 }}>
            <Bell color={color.text3} size={30} />
            <T v="heading" style={{ marginTop: 6 }}>
              All caught up
            </T>
            <T v="callout" style={{ textAlign: 'center' }}>
              {known ? 'What finishes, fails or needs you is listed here.' : 'Update Beluga on your computer to see what happened earlier here.'}
            </T>
          </Animated.View>
        ) : null}
      </ScrollView>
      <Options
        visible={more}
        onClose={() => setMore(false)}
        options={[
          { Icon: CheckCheck, label: 'Mark all read', hidden: !unread.length, onPress: () => inbox.readAll(notices) },
          { Icon: Trash2, label: 'Clear all', sub: 'What waits for an answer stays', hidden: !notices.length && !news.length, onPress: () => (inbox.clearAll(notices), news.forEach((n) => store.dismiss(n))) },
          { Icon: Bell, label: 'Notification settings', onPress: () => router.push('/notifications') },
        ]}
      />
      <Options
        visible={Boolean(held)}
        onClose={() => setHeld(undefined)}
        {...(held ? { title: held.title } : {})}
        options={
          held
            ? [
                { Icon: held.read ? Mail : MailOpen, label: held.read ? 'Mark unread' : 'Mark read', onPress: () => (held.read ? inbox.unread(held) : inbox.read(held)) },
                { Icon: Trash2, label: 'Clear', onPress: () => inbox.clear(held) },
                { Icon: BellOff, label: 'Stop notifications like this', sub: 'On this phone. They stay in this list', hidden: !heldKey || !prefs()[heldKey], onPress: () => heldKey && stopKind(heldKey) },
              ]
            : []
        }
      />
    </Screen>
  );
}

/** What waits: this many at first. */
const WAITING_FIRST = 3;

function stopKind(key: NoticeKey): void {
  setPrefs({ ...prefs(), [key]: false });
  store.toast({ text: 'Off on this phone', tone: 'ok', action: { label: 'Undo', run: () => setPrefs({ ...prefs(), [key]: true }) } });
}

const CLEAR: SwipeLook = { Icon: Trash2, label: 'Clear', tone: 'rose' };
const DISMISS: SwipeLook = { Icon: Trash2, label: 'Dismiss', tone: 'rose' };
const READ: SwipeLook = { Icon: MailOpen, label: 'Read', tone: 'sky' };
const UNREAD: SwipeLook = { Icon: Mail, label: 'Unread', tone: 'sky' };

function Part({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <T v="eyebrow" style={{ paddingHorizontal: 20 }}>
        {title}
      </T>
      <Card style={{ marginHorizontal: 16, overflow: 'hidden' }}>{children}</Card>
    </View>
  );
}

/** Something that waits: a yes and a no on the row when it's as simple as that, else a tap opens it whole. */
function WaitingRow({ n }: { readonly n: ShownNeed }) {
  const swiped = useSwiped();
  const k = kindOf(n.kind);
  const main = mainOf(n);
  const no = dangerOf(n);
  // Choices, words to write, or a yes that must be read whole first: in its own sheet.
  const simple = Boolean(main) && !n.choices?.length && !n.readFirst && !n.group;
  const small = (label: string, onPress: () => void, primary: boolean) => (
    <Press key={label} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${n.title}`} style={{ height: 34, paddingHorizontal: 15, borderRadius: 17, justifyContent: 'center', backgroundColor: primary ? color.primary : color.sunken }}>
      <T v="callout" c={primary ? color.onPrimary : color.text} style={{ fontWeight: '600' }}>
        {label}
      </T>
    </Press>
  );
  return (
    <View style={{ backgroundColor: elevation.card.surface }}>
      <Line Icon={k.Icon} tone="butter" title={n.title} lines={2} sub={[k.label, n.from, ago(n.askedAt)].filter(Boolean).join(' · ')} bold onPress={() => !swiped() && openDetail(n)} />
      <View style={{ flexDirection: 'row', gap: 8, paddingLeft: 56, paddingRight: 14, paddingBottom: 12, marginTop: -2 }}>
        {simple ? [small(main!.label, () => void answer(n, 'main'), true), no ? small(no.label, () => void answer(n, 'danger'), false) : null] : small(n.readFirst ? 'Review' : 'Answer', () => openDetail(n), true)}
      </View>
    </View>
  );
}

function look(n: ShownNotice): { readonly Icon: IconLike; readonly tone: Tone } {
  if (n.tag === 'sentinel') return { Icon: WhaleTail, tone: n.kind === 'problems' ? 'rose' : 'plain' };
  if (n.kind === 'problems' || n.tag === 'conflict') return { Icon: TriangleAlert, tone: 'rose' };
  if (n.kind === 'done') return { Icon: CircleCheck, tone: 'plain' };
  if (n.kind === 'mentions') return { Icon: MessageSquare, tone: 'plain' };
  if (n.kind === 'pr') return { Icon: GitPullRequest, tone: 'plain' };
  if (n.kind === 'people') return { Icon: Users, tone: 'plain' };
  if (n.kind === 'background') return { Icon: SquareTerminal, tone: 'plain' };
  return { Icon: Bell, tone: 'plain' };
}

function NoticeRow({ n, onHold }: { readonly n: ShownNotice; readonly onHold: () => void }) {
  const swiped = useSwiped();
  const href = topicHref(n.topic, n.on);
  const { Icon, tone } = look(n);
  return (
    <View style={{ backgroundColor: elevation.card.surface }}>
      <Line
        Icon={Icon}
        tone={tone}
        title={n.title}
        sub={[n.computer, n.body].filter(Boolean).join(' · ')}
        time={ago(n.at)}
        bold={!n.read}
        dot={!n.read}
        onHold={onHold}
        onPress={() => {
          if (swiped()) return;
          if (!n.read) inbox.read(n);
          // Another computer's plans and whales open there, not here: only its conversations do.
          if (href && (!n.on || n.topic?.startsWith('conv:'))) router.push(href as never);
        }}
      />
    </View>
  );
}

function Line({ Icon, tone, title, lines = 1, sub, time, bold, dot, onPress, onHold }: { readonly Icon: IconLike; readonly tone: Tone; readonly title: string; readonly lines?: number; readonly sub: string; readonly time?: string; readonly bold: boolean; readonly dot?: boolean; readonly onPress: () => void; readonly onHold?: () => void }) {
  return (
    <Press onPress={onPress} {...(onHold ? { onLongPress: onHold, delayLongPress: 350 } : {})} accessibilityLabel={[title, dot ? 'unread' : undefined, time].filter(Boolean).join(', ')} style={{ flexDirection: 'row', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
      <IconBadge Icon={Icon} tone={tone} size={30} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <T v="body" numberOfLines={lines} style={{ flex: 1, fontWeight: bold ? '600' : '400' }}>
            {title}
          </T>
          {time ? <T v="caption" style={{ marginTop: 3 }}>{time}</T> : null}
          {dot ? <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 7, backgroundColor: color.info }} /> : null}
        </View>
        {sub ? (
          <T v="caption" numberOfLines={2}>
            {sub}
          </T>
        ) : null}
      </View>
    </Press>
  );
}
