import { router } from 'expo-router';
import { ChevronRight, Laptop, Plus, Wrench } from 'lucide-react-native';
import { calls } from '../lib/link/calls';
import { computerMarkIcon } from './ComputerMarkIcon';
import { View } from 'react-native';
import { when } from '../../../src/machines/words';
import { ago, useComputers, useFolded, useView, useComputerWords } from '../lib/hooks';
import type { ComputerLinkState } from '../lib/link/computers';
import type { PhoneComputer, WorkView } from '../lib/link/protocol';
import { OnComputer } from '../lib/scope';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import type { IconLike } from './AgentMark';
import { convHref, statusIcon } from './Conv';
import type { Option } from './Options';
import { Button, Card, FoldHead, IconBadge, Press, Row, T } from './ui';

/**
 * Your computers on the phone (BLG-810): each one's mark and name, how it is in one line (as the
 * Mac's Runs on menu says it, and offline with when it was last seen), its work in Work, and the
 * rows of New Task's Runs on sheet. A computer the phone can't reach now shows greyed; its work
 * still opens, read-only, from what the phone kept.
 */

/** Its mark, as the Mac draws it: the icon kept on it, else its distribution's or its kind's (the AWS logo, a Mac mini, Ubuntu's). */
export const computerIcon = (c: Pick<PhoneComputer, 'icon' | 'kind' | 'distro' | 'platform'>): IconLike => computerMarkIcon(c);

/** Your paired computer's own mark (BLG-1441): a MacBook's laptop, an iMac or Mac mini's own, a PC; a laptop until its kind is known. */
export function hereIcon(): IconLike {
  const { mac, platform } = store.getState();
  if (mac?.kind) return computerMarkIcon({ kind: mac.kind, platform: platform ?? 'macos' });
  return platform && platform !== 'macos' ? computerMarkIcon({ platform }) : Laptop;
}

/** The phone reaches it now (or is getting there). */
export const reachable = (s: ComputerLinkState): boolean => s.phase === 'open' || s.phase === 'dialing';

/** Can new work start there now: the phone reaches it, and the Mac said nothing stops it. */
export const takesWork = (s: ComputerLinkState): boolean => s.phase === 'open' && !s.computer.why;

/**
 * Can new work wait for it (BLG-1432): it's away (asleep, offline) but nothing else stops it, and
 * your Mac keeps what you ask in its outbox until it's back (a Mac from 1.71).
 */
export const waitsForIt = (s: ComputerLinkState): boolean => s.phase !== 'open' && s.phase !== 'refused' && !s.computer.why && store.supports('outboxAdd');

/** 1.69 (BLG-1352): another Mac or PC of yours with the app says so first. */
const peerWords = (c: ComputerLinkState['computer']): string => (c.peer ? `${c.platform === 'macos' ? 'Mac' : 'PC'} with the app · ` : '');

/** One line: what it has free (or why it can't take work), or offline since when the phone last reached it. */
export function computerLine(s: ComputerLinkState, now = Date.now()): string {
  if (s.phase === 'open') return `${peerWords(s.computer)}${s.computer.why ?? s.computer.line ?? 'Connected'}`;
  if (s.phase === 'dialing') return 'Connecting…';
  if (s.phase === 'refused') return s.detail ?? 'It turned this phone away';
  return s.lastSeen ? `Offline since ${when(s.lastSeen, now)}` : 'Offline';
}

export function ComputerMark({ s, size = 22 }: { readonly s: ComputerLinkState; readonly size?: number }) {
  return <IconBadge Icon={computerIcon(s.computer)} tone={reachable(s) ? 'sky' : 'plain'} size={size} square />;
}

/** Work's part for your computers: one folding section each, under the Mac's own projects. */
export function ComputersWork() {
  const computers = useComputers();
  if (!computers.length) return null;
  return (
    <View style={{ gap: 12 }}>
      <T v="eyebrow" style={{ paddingHorizontal: 20, marginTop: 8 }}>
        Your computers
      </T>
      {computers.map((s) => (
        <OnComputer.Provider key={s.computer.id} value={s.computer.id}>
          <ComputerSection s={s} />
        </OnComputer.Provider>
      ))}
    </View>
  );
}

/** One computer's conversations, over its own link (its `work` view), each opening there. */
function ComputerSection({ s }: { readonly s: ComputerLinkState }) {
  const fold = useFolded('work-computers');
  const work = useView<WorkView>('work');
  const id = s.computer.id;
  const live = reachable(s);
  const convs = (work?.data.projects ?? []).flatMap((p) => p.conversations.map((c) => ({ c, project: p.name })));
  return (
    <View style={{ opacity: live ? 1 : 0.55 }} accessibilityLabel={`${s.computer.name}, ${computerLine(s)}`}>
      <FoldHead folded={fold.folded(id)} onToggle={() => fold.toggle(id)} lead={<ComputerMark s={s} />} label={s.computer.name} {...(convs.length ? { count: convs.length } : {})} />
      <T v="caption" numberOfLines={1} style={{ paddingHorizontal: 20, marginTop: -2 }}>
        {computerLine(s)}
      </T>
      <SetUpLine s={s} />
      {fold.folded(id) ? null : (
        <Card style={{ marginHorizontal: 16, marginTop: 6 }}>
          {convs.length ? (
            convs.map(({ c, project }, i) => {
              const st = statusIcon(c.needsYou ? 'waiting' : c.status);
              return <Row key={c.topic} first={i === 0} Icon={st.Icon} tone={live ? st.tone : 'plain'} label={c.title} sub={[project, c.needsYou ? 'Needs you' : c.status === 'working' ? c.last : undefined, ago(c.lastAt)].filter(Boolean).join(' · ') || c.last} onPress={() => router.push(convHref(c.topic, id) as never)} />;
            })
          ) : (
            <Row first Icon={Plus} label={work ? 'Nothing here yet' : live ? 'Loading its work…' : 'Not reached yet'} sub={`Start work on ${s.computer.name} from New Task`} onPress={() => router.push('/ask' as never)} />
          )}
        </Card>
      )}
    </View>
  );
}

/**
 * 1.70 (BLG-1408): what isn't ready there and Set Up (through your Mac), or how a Set Up going
 * there is. A sign-in it waits for comes in Needs You, with its page and code.
 */
function SetUpLine({ s }: { readonly s: ComputerLinkState }) {
  const { setup, notReady, name, id } = s.computer;
  if (setup) {
    return (
      <T v="caption" c={color.info} numberOfLines={2} style={{ paddingHorizontal: 20, marginTop: 2 }}>
        {setup}
      </T>
    );
  }
  if (!notReady) return null;
  const start = () => void store.call(calls.setUp(id), { queue: false }).catch((e: Error) => store.toast({ text: e.message, tone: 'error' }));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, marginTop: 6 }}>
      <T v="caption" numberOfLines={1} style={{ flex: 1 }}>
        {`${notReady} not ready on ${name}`}
      </T>
      <Button quiet Icon={Wrench} label="Set Up" onPress={start} style={{ height: 36, paddingHorizontal: 14 }} />
    </View>
  );
}

/** Runs on's rows (New Task): This Mac, then each computer with its line; one that can't take work says why instead of being picked. */
export function runsOnOptions(computers: readonly ComputerLinkState[], pick: (on: string | undefined) => void): Option[] {
  return [
    { Icon: hereIcon(), label: store.words().This, sub: store.getState().phase === 'open' ? `${store.words().Your}, where you paired this phone` : `${store.words().Your} is away: it starts when it wakes`, onPress: () => pick(undefined) },
    ...computers.map((s) => ({
      Icon: computerIcon(s.computer),
      label: s.computer.name,
      sub: waitsForIt(s) ? `${computerLine(s)} · what you ask waits for it` : computerLine(s),
      tone: (takesWork(s) ? 'sky' : 'plain') as Option['tone'],
      onPress: () => (takesWork(s) || waitsForIt(s) ? pick(s.computer.id) : store.toast({ text: `${s.computer.name} can’t take work now: ${computerLine(s)}`, tone: 'info' })),
    })),
  ];
}

/** The one row: "[icon] This Mac ›", the device alone ("Runs on" is its sheet's title and what a screen reader says, BLG-1441). */
export function RunsOnRow({ on, onPress }: { readonly on: ComputerLinkState | undefined; readonly onPress: () => void }) {
  const w = useComputerWords();
  const Icon = on ? computerIcon(on.computer) : hereIcon();
  return (
    <Press onPress={onPress} accessibilityRole="button" accessibilityLabel={`Runs on ${on?.computer.name ?? w.This}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginTop: 10, height: 40, paddingHorizontal: 12, borderRadius: 20, backgroundColor: color.sunken }}>
      <Icon color={color.text} size={15} strokeWidth={1.9} />
      <T v="callout" c={color.text} numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>
        {on?.computer.name ?? w.This}
      </T>
      <ChevronRight color={color.text2} size={16} />
    </Press>
  );
}
