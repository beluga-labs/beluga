import { useEffect, useState, type ReactNode } from 'react';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Kbd, Tip, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { openSheet } from '../lib/sheets.js';
import type { OnceTrigger, ScheduleTrigger } from '@beluga/core/sentinel/model.js';
import type { Args } from '@beluga/ipc/api.js';
import { FIRST_PRESET, type SchedulePreset, once, presetHint, presetLabel, presetRepeats, presetTrigger, scheduleDraft, schedulePresets, whenLabel, whenWords } from './schedule-model.js';
import { type SpokenTime, spokenTime } from './schedule-words.js';
import s from './composer.module.css';

/**
 * The message box as a schedule (BLG-1023): '/schedule', the mode menu's Schedule, or the
 * Info panel's Schedules + turn the box into one. A banner says when it will send: at the time the
 * message starts with ("in 10 minutes …"), which isn't sent with it, else at the When chip's
 * preset. A preset you pick wins over the words, and then they're sent whole; the chip's first row
 * gives the words back their say. Custom… opens the full sheet, and Schedule makes the sentinel, on.
 * esc, or backspace in an empty box, goes back to an ordinary message.
 */

/** The Info panel's Schedules + asks the box of this chat to turn into a schedule. */
export const SCHEDULE_EVENT = 'beluga:schedule';
export const askToSchedule = (channel: string): void => void document.dispatchEvent(new CustomEvent(SCHEDULE_EVENT, { detail: channel }));

/** The preset picked last, so the next schedule starts there. */
let lastPreset: SchedulePreset = FIRST_PRESET;

export interface ScheduleMode {
  readonly on: boolean;
  enter(): void;
  leave(): void;
  /** Make the schedule from these words → whether it was made (a refusal is a toast, only a time makes none; the words stay). */
  schedule(words: string): Promise<boolean>;
  readonly banner: ReactNode;
  /** Where the words of the box are that say when it sends, for the box to mark; none when a preset does. */
  readonly span: SpokenTime['span'] | undefined;
  readonly chip: ReactNode;
  /** The Schedule button, in place of Send: off until there's a message (a time alone is none). */
  button(send: () => void, sendKeys: string): ReactNode;
  /** The mode menu's way in. */
  readonly item: ActionItem | undefined;
}

export function useScheduleMode({ channel, can, words, clear }: { channel: string; can: boolean; words: () => string; clear: () => void }): ScheduleMode {
  const api = useApi();
  const { client } = useBeluga();
  const self = useApp((st) => st.selfId);
  const projectId = useApp((st) => (channel.startsWith('ws:') ? findWorkspace(st.projects, channel.slice(3))?.projectId : undefined));
  const [inChat, setInChat] = useState<string | undefined>(undefined);
  const [preset, setPresetState] = useState<SchedulePreset>(lastPreset);
  /** A preset was picked for this message: a time in its words is only words. */
  const [byHand, setByHand] = useState(false);
  const on = can && inChat === channel;
  const now = Date.now();
  // 'This evening' passed while the box waited: tomorrow morning instead.
  const picked = schedulePresets(now).includes(preset) ? preset : FIRST_PRESET;

  const enter = (): void => {
    setInChat(channel);
    setByHand(false);
    document.dispatchEvent(new Event('beluga:focus-composer'));
  };
  const leave = (): void => setInChat(undefined);
  const pick = (p: SchedulePreset): void => {
    lastPreset = p;
    setPresetState(p);
    setByHand(true);
  };
  /** When `text` would send from `at`, and the message it leaves. */
  const read = (text: string, at: number): { readonly trigger: OnceTrigger | ScheduleTrigger; readonly message: string; readonly said?: SpokenTime } => {
    const said = byHand ? undefined : spokenTime(text, at);
    return said ? { trigger: once(said.at), message: said.message, said } : { trigger: presetTrigger(picked, at), message: text };
  };

  useEffect(() => {
    if (!can) return undefined;
    const onAsk = (e: Event): void => {
      if ((e as CustomEvent<string>).detail === channel) enter();
    };
    document.addEventListener(SCHEDULE_EVENT, onAsk);
    return () => document.removeEventListener(SCHEDULE_EVENT, onAsk);
  }, [can, channel]);

  const schedule = async (text: string): Promise<boolean> => {
    const { trigger, message: prompt } = read(text, Date.now());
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

  const custom = (): void => {
    const { message, said } = read(words(), Date.now());
    const prompt = message.trim();
    // Made there: the words it took leave the box, and the box is a message again.
    openSheet({
      kind: 'schedule',
      channel,
      ...(prompt ? { prompt } : {}),
      ...(said ? { moment: said.moment } : {}),
      onMade: () => {
        setInChat(undefined);
        clear();
      },
    });
  };

  const text = on ? words() : '';
  const { trigger, message, said } = read(text, now);
  const when = whenWords(trigger, now);
  // Offered while the message starts with a time, also once a preset took its place.
  const written = said ?? spokenTime(text, now);
  const presets = schedulePresets(now);
  const items: ActionItem[] = [
    ...(written ? [{ label: `As written: “${written.phrase}”`, hint: whenWords(once(written.at), now), checked: Boolean(said), onSelect: () => setByHand(false) }] : []),
    ...presets.map((p, i) => ({
      label: presetLabel(p, now),
      hint: presetHint(p, now),
      checked: !said && p === picked,
      ...((i === 0 && written) || (i > 0 && presetRepeats(p) && !presetRepeats(presets[i - 1]!)) ? { separate: true } : {}),
      onSelect: () => pick(p),
    })),
    { label: 'Custom…', hint: 'Another time, or how often', icon: 'calendar', separate: true, onSelect: custom },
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

  const label = said ? whenLabel(trigger, now) : presetLabel(picked, now);
  const chip = (
    <ActionsDropdown align="start" items={items}>
      <button type="button" className={cx(s.chip, s.chipOn)} aria-label={`When: ${label}`} title="When it sends">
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

  // One of the modes in the box's mode menu, beside Act and the plans.
  const item: ActionItem | undefined = can ? { label: 'Schedule', hint: 'Send it later, or again and again', checked: on, onSelect: enter } : undefined;

  return { on, enter, leave, schedule, banner, span: said?.span, chip, button, item };
}

/** The banner: when it sends, and which words of the box are that time. */
function bannerWords(when: string, message: string, said: SpokenTime | undefined): string {
  if (!said) return `Sends this here ${when}, as if you wrote it then`;
  return message ? `Sends this here ${when}: “${said.phrase}” is the time, the rest is the message` : `Sends here ${when}: now write the message`;
}
