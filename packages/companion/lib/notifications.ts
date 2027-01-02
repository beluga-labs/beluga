import * as Notifications from 'expo-notifications';
import { Linking, Platform } from 'react-native';
import { stayConnected } from '../modules/stay-connected';
import { kv } from './kv';
import { type Call, calls } from './link/calls';
import { keyOfNudge, type NoticeKey, notifies, type NotifyPrefs, type NudgeFrame, readPrefs } from './notice-rules';
import { type PushState, webApp } from '../../../src/shared/web-app';
import { ink } from './theme';

/**
 * Notifications, the phone's side (docs/companion.md, "Notifications"): your switches, Android's
 * permission and channels, showing a nudge, its buttons, and taking it down once it's answered
 * elsewhere. The store decides when (lib/store.ts); the rules are in lib/notice-rules.ts.
 */

export const prefs = (): NotifyPrefs => readPrefs(kv.get<Partial<NotifyPrefs>>('notify'));
export const setPrefs = (p: NotifyPrefs): void => {
  kv.set('notify', p);
  // A browser's are the computer's to follow: it decides what it sends (src/daemon/web-push.ts).
  webApp()?.pushPrefs(p);
};

export async function permission(ask: boolean): Promise<'granted' | 'denied' | 'unsupported' | PushState> {
  if (Platform.OS === 'web') return (await webApp()?.pushState().catch(() => undefined)) ?? 'unsupported';
  try {
    const now = await Notifications.getPermissionsAsync();
    if (now.granted) {
      // Made once permission is there, whichever way it came (Android's settings too).
      await channels();
      return 'granted';
    }
    if (!ask) return 'denied';
    // Turned off in Android's settings: it won't ask again, so take you there instead of doing nothing.
    if (!now.canAskAgain) {
      await Linking.openSettings();
      return 'denied';
    }
    const r = await Notifications.requestPermissionsAsync();
    if (r.granted) await channels();
    return r.granted ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}

const CHANNEL: Record<NoticeKey, { readonly id: string; readonly name: string }> = {
  needsYou: { id: 'needs-you', name: 'Needs you' },
  done: { id: 'done', name: 'Finished' },
  problems: { id: 'problems', name: 'Problems' },
  mentions: { id: 'mentions', name: 'Messages' },
  pod: { id: 'pod', name: 'Pod' },
};

/** Android channels: Needs you is high priority (heads-up); the rest are quiet. */
async function channels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  for (const [key, c] of Object.entries(CHANNEL)) {
    await Notifications.setNotificationChannelAsync(c.id, key === 'needsYou' ? { name: c.name, importance: Notifications.AndroidImportance.HIGH, lightColor: ink.peach } : { name: c.name, importance: Notifications.AndroidImportance.DEFAULT });
  }
}

// ---- showing one

/** What a notification carries: where it opens, and the need it's about with the calls its buttons make. */
interface Carried {
  readonly topic?: string;
  /** The need as the phone lists it (a computer's under an id of its own, lib/link/needs.ts). */
  readonly need?: string;
  readonly buttons?: readonly Call[];
  readonly reply?: NonNullable<NonNullable<NudgeFrame['need']>['answer']>;
}

/** One notification per thing: a need by its id, else the latest about its conversation. */
const needTag = (need: string): string => `need:${need}`;

/**
 * The buttons, as a category (Android and iOS want them registered first, by name). A button works
 * without opening the app: Stay connected keeps it running, and only then does a nudge come here.
 */
async function category(buttons: readonly Call[], reply: Carried['reply']): Promise<string | undefined> {
  const actions: Notifications.NotificationAction[] = [
    ...(reply ? [{ identifier: 'reply', buttonTitle: 'Reply', textInput: { submitButtonTitle: reply.label ?? 'Send', placeholder: 'Your answer' }, options: { opensAppToForeground: false } }] : []),
    ...buttons.map((b, i) => ({ identifier: `b${i}`, buttonTitle: b.label, options: { opensAppToForeground: false, isAuthenticationRequired: true } })),
  ].slice(0, 3);
  if (!actions.length) return undefined;
  const id = `n${hash(actions.map((a) => `${a.identifier}:${a.buttonTitle}`).join('|'))}`;
  await Notifications.setNotificationCategoryAsync(id, actions);
  return id;
}
const hash = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

/** Show a nudge that came while the app is away, as your switches say. `need`: its id as the phone lists it. */
export async function notifyNudge(n: NudgeFrame, need?: string): Promise<void> {
  if (Platform.OS === 'web' || !notifies(prefs(), n, Date.now())) return;
  const buttons: Call[] = (n.need?.actions ?? []).map((a) => ({ method: a.method, args: a.args, label: a.label }) as Call);
  const carried: Carried = { ...(n.topic ? { topic: n.topic } : {}), ...(need ? { need } : {}), ...(buttons.length ? { buttons } : {}), ...(n.need?.answer ? { reply: n.need.answer } : {}) };
  try {
    const categoryIdentifier = need ? await category(buttons, carried.reply) : undefined;
    await present(need ? needTag(need) : `${n.kind}:${n.topic ?? n.id ?? n.title}`, { title: n.title, body: n.body, data: { ...carried }, ...(categoryIdentifier ? { categoryIdentifier } : {}) }, keyOfNudge(n));
  } catch {
    // No permission: the inbox has it when you're back.
  }
}

const present = (identifier: string, content: Notifications.NotificationContentInput, key: NoticeKey): Promise<string> =>
  Notifications.scheduleNotificationAsync({
    identifier,
    content: { ...content, ...(key === 'needsYou' ? { priority: Notifications.AndroidNotificationPriority.HIGH } : {}) },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL[key].id } : null,
  });

/** Answered elsewhere (or here): its notification goes. */
export function takeDown(needs: readonly string[]): void {
  if (Platform.OS === 'web') return;
  for (const need of needs) void Notifications.dismissNotificationAsync(needTag(need)).catch(() => undefined);
}

/** The app is in front: what's in the tray is on screen now. */
export function clearTray(): void {
  if (Platform.OS !== 'web') void Notifications.dismissAllNotificationsAsync().catch(() => undefined);
}

// ---- answering one

export interface NoticeHandlers {
  readonly open: (to: { readonly topic?: string; readonly need?: string }) => void;
  /** Make the call an answer is, on the computer the need is from. Rejects when it didn't go through. */
  readonly answer: (need: string, call: Call) => Promise<void>;
}

/**
 * Taps on notifications and on their buttons, from now on (and the tap that opened the app). A
 * button on a locked phone does nothing: whoever holds the phone could press it, so it asks to unlock.
 */
export function watchNotices(h: NoticeHandlers): () => void {
  if (Platform.OS === 'web') return () => undefined;
  const taken = new Set<string>();
  const take = (r: Notifications.NotificationResponse): void => {
    const key = `${r.notification.request.identifier}|${r.notification.date}|${r.actionIdentifier}`;
    if (taken.has(key)) return;
    taken.add(key);
    void respond(r, h);
  };
  const first = Notifications.getLastNotificationResponse();
  if (first) {
    take(first);
    Notifications.clearLastNotificationResponse();
  }
  const sub = Notifications.addNotificationResponseReceivedListener(take);
  return () => sub.remove();
}

async function respond(r: Notifications.NotificationResponse, h: NoticeHandlers): Promise<void> {
  const { content, identifier } = r.notification.request;
  const c = (content.data ?? {}) as Carried;
  const pressed = /^b(\d)$/.exec(r.actionIdentifier);
  const call = pressed ? c.buttons?.[Number(pressed[1])] : r.actionIdentifier === 'reply' && c.reply ? calls.answer({ answer: c.reply }, r.userText?.trim() ?? '') : undefined;
  if (!pressed && r.actionIdentifier !== 'reply') return h.open(c);
  if (!c.need || !call) return h.open(c);
  const again = (title: string): Promise<string> => present(identifier, { title, body: content.body ?? '', data: { ...c }, ...(content.categoryIdentifier ? { categoryIdentifier: content.categoryIdentifier } : {}) }, 'needsYou');
  try {
    if (stayConnected.locked()) return void (await again(`Unlock to answer: ${content.title ?? ''}`.replace(/^(Unlock to answer: )+/, '$1')));
    await h.answer(c.need, call);
    takeDown([c.need]);
  } catch {
    await again(`Not sent: ${content.title ?? ''}`.replace(/^(Not sent: )+/, '$1')).catch(() => undefined);
  }
}
