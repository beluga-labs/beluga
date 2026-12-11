import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Kbd, Tip, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import type { OnceTrigger, ScheduleTrigger } from '@beluga/core/sentinel/model.js';
import type { Args } from '@beluga/ipc/api.js';
import { FIRST_PRESET, type SchedulePreset, clockHint, once, presetHint, presetLabel, presetRepeats, presetTrigger, scheduleDraft, schedulePresets, whenLabel, whenWords } from './schedule-model.js';
import { type SpokenTime, mayStartWithTime, spokenTime } from './schedule-words.js';
import { Fold } from './KeyPasteCard.js';
import { type TimeOffer, TimeOfferCard } from './TimeOfferCard.js';
import s from './composer.module.css';

/**
 * The message box as a schedule (BLG-1023): '/schedule', the mode menu's Schedule, or the
 * Info panel's Schedules + turn the box into one. A banner says when it will send, and one When chip
 * (in place of the mode's) picks it. Custom… opens the full sheet, and Schedule makes the sentinel, on.
 * esc, or backspace in an empty box, goes back to an ordinary message.
 *
 * A message that starts with a time ("in 10 minutes …") is never scheduled by itself (BLG-1267): once
 * you stop typing, a card above the box offers it. Schedule uses it (the box turns into a schedule,
 * the words a pill, and they aren't sent); Keep as Words, esc or a preset leaves them as words and
 * doesn't ask again about them; the When chip's menu switches between the two.
 */

/** The Info panel's Schedules + asks the box of this chat to turn into a schedule. */
export const SCHEDULE_EVENT = 'beluga:schedule';
export const askToSchedule = (channel: string): void => void document.dispatchEvent(new CustomEvent(SCHEDULE_EVENT, { detail: channel }));

/** The box's time words: offered (a soft underline) or the time it sends at (a pill; `pop` grows it in). */
export interface TimeSpan {
  readonly start: number;
  readonly end: number;
  readonly state: 'offer' | 'set';
  readonly pop?: number;
}

/** How long the words stay still before the card offers their time (none while you type). */
const SETTLE_MS = 650;
const MINUTE = 60_000;
const keyOf = (phrase: string): string => phrase.toLowerCase().replace(/\s+/g, ' ');

/** The preset picked last, so the next schedule starts there. */
let lastPreset: SchedulePreset = FIRST_PRESET;

export interface ScheduleMode {
  readonly on: boolean;
  enter(): void;
  leave(): void;
  /** Make the schedule from these words → whether it was made (a refusal is a toast, only a time makes none; the words stay). */
  schedule(words: string): Promise<boolean>;
  readonly banner: ReactNode;
  /** Where the box's time words are, for it to mark: offered by the card, or the time it sends at. */
  readonly span: TimeSpan | undefined;
  /** The card that offers the time, for above the box. */
  readonly card: ReactNode;
  /** The card is asking: esc keeps the words. */
  readonly offering: boolean;
  readonly keepWords: () => void;
  readonly chip: ReactNode;
  /** The Schedule button, in place of Send: off until there's a message (a time alone is none). */
  button(send: () => void, sendKeys: string): ReactNode;
  /** The mode menu's way in. */
  readonly item: ActionItem | undefined;
}

export function useScheduleMode({ channel, can, offer: mayOffer, words, clear }: { channel: string; can: boolean; offer: boolean; words: () => string; clear: () => void }): ScheduleMode {
  const api = useApi();
  const { client } = useBeluga();
  const self = useApp((st) => st.selfId);
  const projectId = useApp((st) => (channel.startsWith('ws:') ? findWorkspace(st.projects, channel.slice(3))?.projectId : undefined));
  const [inChat, setInChat] = useState<string | undefined>(undefined);
  const [preset, setPresetState] = useState<SchedulePreset>(lastPreset);
  /** The time in the words is the one it sends at: only once you said so. */
  const [took, setTook] = useState(false);
  /** Time words you kept as words: not offered again while they're in the box. */
  const [asWords, setAsWords] = useState<readonly string[]>([]);
  /** The time words that stayed still long enough to offer. */
  const [settled, setSettled] = useState<string | undefined>(undefined);
  const [pop, setPop] = useState(0);
  const on = can && inChat === channel;
  const now = Date.now();
  const minute = Math.floor(now / MINUTE);
  // 'This evening' passed while the box waited: tomorrow morning instead.
  const picked = schedulePresets(now).includes(preset) ? preset : FIRST_PRESET;

  const text = on || (can && mayOffer) ? words() : '';
  // Read once per words (and minute): most messages fail the first look and cost nothing.
  const spoken = useMemo(() => (mayStartWithTime(text) ? spokenTime(text, now) : undefined), [text, minute]);
  const phraseKey = spoken ? keyOf(spoken.phrase) : undefined;
  const said = on && took ? spoken : undefined;
  const kept = phraseKey !== undefined && asWords.includes(phraseKey);
  // Outside a schedule, only a time with a message after it ("tomorrow" alone is an answer, not a schedule).
  const offered = spoken && !said && !kept && settled === phraseKey && (on || spoken.message.trim()) ? spoken : undefined;

  useEffect(() => {
    if (!phraseKey) return setSettled(undefined);
    const timer = setTimeout(() => setSettled(phraseKey), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [phraseKey]);
  // The time words went: a time typed later is offered again, never taken by itself.
  useEffect(() => {
    if (!spoken) setTook(false);
  }, [Boolean(spoken)]);
  useEffect(() => {
    if (!text) setAsWords([]);
  }, [Boolean(text)]);

  const focus = (): void => void document.dispatchEvent(new Event('beluga:focus-composer'));
  const enter = (): void => {
    setInChat(channel);
    setTook(false);
    focus();
  };
  const leave = (): void => setInChat(undefined);
  const keepWords = (): void => {
    if (phraseKey) setAsWords((was) => (was.includes(phraseKey) ? was : [...was, phraseKey]));
    setTook(false);
    focus();
  };
  const use = (): void => {
    if (!on) setInChat(channel);
    setTook(true);
    setPop((n) => n + 1);
    focus();
  };
  const pick = (p: SchedulePreset): void => {
    lastPreset = p;
    setPresetState(p);
    // A preset picked: the time words are only words now.
    keepWords();
  };
  /** When `text` would send from `at`, and the message it leaves. */
  const read = (from: string, at: number, useWords: boolean): { readonly trigger: OnceTrigger | ScheduleTrigger; readonly message: string; readonly said?: SpokenTime } => {
    const time = useWords ? spokenTime(from, at) : undefined;
    return time ? { trigger: once(time.at), message: time.message, said: time } : { trigger: presetTrigger(picked, at), message: from };
  };

  useEffect(() => {
    if (!can) return undefined;
    const onAsk = (e: Event): void => {
      if ((e as CustomEvent<string>).detail === channel) enter();
    };
    document.addEventListener(SCHEDULE_EVENT, onAsk);
    return () => document.removeEventListener(SCHEDULE_EVENT, onAsk);
  }, [can, channel]);

  const schedule = async (from: string): Promise<boolean> => {
    const { trigger, message: prompt } = read(from, Date.now(), Boolean(said));
    if (!self || !prompt.trim()) return false;
    try {
      const made = await api.sentinel.create(scheduleDraft({ trigger, prompt, ref: `${self}/${channel}`, ...(projectId ? { projectId } : {}) }) as Args<'sentinel.create'>[0]);
      // You made it by hand, so it starts on (an agent's starts paused).
      await api.sentinel.pause(made.id, false);
      toast(client, `Scheduled: sends here ${whenWords(trigger, Date.now())}`, 'success');
      setInChat(undefined);
      return true;
    } catch (err) {
      toast(client, `Couldn’t schedule it: ${err instanceof Error ? err.message.replace(/^Error: /, '') : String(err)}`, 'error');
      return false;
    }
  };

  /** The full sheet, with the message and (when `useWords`) the time its words say. */
  const custom = (useWords: boolean): void => {
    const { message, said: time } = read(words(), Date.now(), useWords);
    const prompt = message.trim();
    // Made there: the words it took leave the box, and the box is a message again.
    openSheet({
      kind: 'schedule',
      channel,
      ...(prompt ? { prompt } : {}),
      ...(time ? { moment: time.moment } : {}),
      onMade: () => {
        setInChat(undefined);
        clear();
      },
    });
  };

  const { trigger, message } = read(on ? text : '', now, Boolean(said));
  const when = whenWords(trigger, now);
  const presets = schedulePresets(now);
  const quoted = spoken ? `“${spoken.phrase}”` : '';
  const items: ActionItem[] = [
    ...(spoken && said
      ? [
          { label: quoted, hint: clockHint(spoken.at, now), checked: true, onSelect: () => undefined },
          { label: 'Keep as Words', hint: `Sends ${quoted} too`, onSelect: keepWords },
        ]
      : spoken
        ? [{ label: `Use ${quoted}`, hint: clockHint(spoken.at, now), icon: 'clock' as const, onSelect: use }]
        : []),
    ...presets.map((p, i) => ({
      label: presetLabel(p, now),
      hint: presetHint(p, now),
      checked: !said && p === picked,
      ...((i === 0 && spoken) || (i > 0 && presetRepeats(p) && !presetRepeats(presets[i - 1]!)) ? { separate: true } : {}),
      onSelect: () => pick(p),
    })),
    { label: 'Custom…', hint: 'Another time, or how often', icon: 'calendar', separate: true, onSelect: () => custom(Boolean(said)) },
    { label: 'Send Now Instead', hint: 'An ordinary message', icon: 'send', separate: true, onSelect: leave },
  ];

  const banner = (
    <div className={s.planBanner} role="status">
      <span className={s.planTag}>
        <Icon name="clock" size={11} />
        Schedule
      </span>
      <span className={s.planHint}>{bannerWords(when, message, said)}</span>
      <span className={s.flex} />
      <span className={s.planKeys}>
        <Kbd>esc</Kbd> to leave
      </span>
    </div>
  );

  // One chip for the schedule: when it sends (the banner says it's a schedule), its menu all the ways to change that.
  const label = said ? whenLabel(trigger, now) : presetLabel(picked, now);
  const chip = (
    <ActionsDropdown align="start" items={items}>
      <button type="button" className={cx(s.chip, s.chipOn)} aria-label={`When: ${label}`} title="When it sends" data-pop={said ? pop : undefined}>
        <Icon name="clock" size={12} />
        <span className={s.chipLabel}>{label}</span>
        <Icon name="chevronDown" size={9} />
      </button>
    </ActionsDropdown>
  );

  const button = (send: () => void, sendKeys: string): ReactNode => {
    const ready = Boolean(message.trim());
    return (
      <Tip label={`Schedule it: sends here ${when}`} keys={sendKeys}>
        <button type="button" className={cx(s.split, s.answer, ready && s.splitReady)} onClick={send} disabled={!ready} aria-label="Schedule">
          <Icon name="clock" size={12} />
          <span className={s.chipLabel}>Schedule</span>
        </button>
      </Tip>
    );
  };

  // The card folds away with what it last said, whichever way it went.
  const offer: TimeOffer | undefined = offered ? { phrase: offered.phrase, when: whenWords(once(offered.at), now), clock: clockHint(offered.at, now), scheduling: on } : undefined;
  const last = useRef<TimeOffer | undefined>(undefined);
  const [gone, setGone] = useState(true);
  if (offer) last.current = offer;
  useEffect(() => {
    if (offer) setGone(false);
  }, [Boolean(offer)]);
  const shown = offer ?? (gone ? undefined : last.current);
  const card = shown ? (
    <Fold folding={!offer} onGone={() => setGone(true)}>
      <TimeOfferCard offer={shown} onUse={use} onChange={() => custom(true)} onKeepWords={keepWords} />
    </Fold>
  ) : null;

  const span: TimeSpan | undefined = said ? { ...said.span, state: 'set', pop } : offered ? { ...offered.span, state: 'offer' } : undefined;

  // One of the modes in the box's mode menu, beside Act and the plans.
  const item: ActionItem | undefined = can ? { label: 'Schedule', hint: 'Send it later, or again and again', checked: on, onSelect: enter } : undefined;

  return { on, enter, leave, schedule, banner, span, card, offering: Boolean(offer), keepWords, chip, button, item };
}

/** The banner: when it sends, and which words of the box are that time. */
function bannerWords(when: string, message: string, said: SpokenTime | undefined): string {
  if (!said) return `Sends this here ${when}, as if you wrote it then`;
  return message ? `Sends this here ${when}: “${said.phrase}” is the time, the rest is the message` : `Sends here ${when}: now write the message`;
}
